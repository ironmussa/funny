# Design

## Context

- Project secrets are read once per agent start by `loadProjectSecrets` (`runtime/services/agent-startup/project-secrets.ts`), through `data:get_project_secrets`, and put into the environment by `composeAgentEnv` and `planEnv`. Nothing in the system prompt mentions them. The system prompt is assembled by `buildSystemPrefix` (`agent-startup/system-prefix.ts`) from tagged blocks (`[PROJECT INSTRUCTIONS]`, `[PREVIEWABLE ASSETS]`, …).
- `funny` MCP tools live in `runtime/services/agent-*-tools.ts`. `funny_factory_request_approval` already follows the pattern this change needs: it creates a card in the thread through a data operation, returns at once, and the member answers in the browser.
- The server delivers follow-ups to a thread's own runner, signed as the owner (`postThreadFollowUp`, used by thread-to-thread messages). A follow-up starts a new agent start, which reloads secrets.
- Redaction (`AgentMessageHandler.handle`) replaces delivered values of 8 characters or more with `[secret:NAME]`.

## Goals / Non-Goals

**Goals:**

- The value a user gives an agent never crosses the browser ⇄ model path: not in messages, events, prompts or logs.
- Reuse the existing secret store, keyring, data-scope rules and follow-up delivery. Add no new runner → server trust.

**Non-Goals:**

- Hiding a value from the agent's own shell: a delivered value can be printed by the agent, as today (see Risks).
- External secret providers (1Password and others), a credential-injecting proxy, and `secretRef` consumers (Decision 6).

## Decisions

### 1. The tool returns at once; the answer arrives as a follow-up

`funny_request_secret` creates the request (`data:secret_request_create`) and returns the request id. When the owner answers, declines, or the request expires, the server posts a follow-up to the thread through `postThreadFollowUp`, signed as the owner (the owner did act on the card) and prefixed `[funny]`, queued if the agent is running. A separate system author would need its own body field and a browser-route guard like `threadMessage`; deferred.

- **Why:** a blocking tool would hold the MCP HTTP call past its idle timeout (`FUNNY_AGENT_MCP_IDLE_TIMEOUT_S`, 120 s), and would not survive a runner restart. A follow-up also starts a new agent start, which is exactly what a `secret` delivery needs to reach the environment. A start may reuse a live agent process (`sendPrompt`), which keeps its spawn-time environment and system prompt, so the launch plan passes a digest of the delivered secrets (`secretsKey`) and the orchestrator respawns the process when it changed.
- **Alternative:** long-poll inside the tool, as t3code does. Rejected for the timeout, and because the environment cannot change inside a running process anyway.

### 2. Value storage: one table, a stored state machine

`secret_requests(id, thread_id, user_id, project_id, name, reason, delivery, state, ciphertext, shared, allow_in_sandbox, expires_at, created_at, answered_at, delivered_at)`.

Transitions, each written with a compare-and-set on `state`:

```
pending ──answer──▶ saved ──runner wrote file──▶ delivered ──24 h / archive──▶ removed
   │                  (secret delivery: saved → delivered at once, the value moves to project_secrets)
   ├──decline──▶ declined
   ├──30 min───▶ expired
   └──archive──▶ cancelled
```

`ciphertext` holds the value (keyring-encrypted) only in `saved` for `file` delivery, and is set to `NULL` in the same update that moves the row to `delivered`. A `secret` delivery never fills it: the answer writes the project secret through the existing writer (`services/project-secrets.ts`, same validation, `manage` / `steer` checks, audit) and marks the row `delivered` in one transaction.

- **Alternative:** keep `file` values in memory on the server until the runner asks. Rejected: lost on restart, and wrong with several server instances.

### 3. The runner pulls a `file` value; it is never pushed

The follow-up for a `file` answer carries only the request id. Before that agent start, the runtime calls `data:secret_request_take_value(requestId)`, declared in `runner-data-operations` with scope `refs` (thread owner's runner in the project scope, or the thread's own sandbox runner; scratch threads: the owner's general runner). The server answers the value once and moves the row to `delivered`. The runtime writes `<dataDir>/secret-files/<userId>/<threadId>/<requestId>` with mode `0600` (directory `0700`), and adds the value to the thread's redaction set.

- **Why:** same direction and checks as `data:get_project_secrets`. No new server → runner sink, so the `runner-request-isolation` proofs are untouched.
- **Windows runners:** `chmod` does not restrict reads there; the directory is under the user's profile (`~/.funny`), whose inherited ACL admits only the user, SYSTEM and administrators.
- **Redaction across starts:** a value is taken once, but its file lives 24 hours, so every start adds the values of the files still on disk to the thread's redaction.
- **Removal:** with the thread's workspace (`workspace-cleanup.ts`, worktree and scratch threads) and by the runner's hourly sweep after 24 hours. A local-mode thread has no workspace cleanup, so its files go with the sweep.

### 4. Card and answer path

Read, answer and decline are a tRPC group `secretRequests`: `get` on `threadProcedure('view')` (a steer sharee sees the card read-only), `answer` and `decline` on `threadProcedure('owner')` (a steer sharee gets 404; public API tokens never reach tRPC). The value travels in the request body only. The card is the tool call's own card (`components/tool-cards/SecretRequestCard.tsx`, routed from `dispatch.tsx`): the tool output carries only `secret_request: <id>`, and the card reads the request through `data/secret-requests/` (a query, polled every 4 s while pending) instead of a new realtime event. Built with shadcn `Input type="password"`, `Switch` (shared, sandbox) and `Button`, with `data-testid`s.

### 5. Names in the system prompt

`data:get_project_secrets` already returns `{ name, value }`; it gains `description`. `buildSystemPrefix` takes `secretNames: { name, description? }[]`, built from the same list `composeAgentEnv` receives (after personal override and the sandbox filter), so the prompt cannot name a variable the environment lacks. It renders:

```
[PROJECT SECRETS]
These environment variables are set for your commands. Use them by name
($NAME, process.env.NAME). Never print their values, write them to files or
commits, or run env/printenv to see them. Need a credential that is not here?
Ask the user with funny_request_secret; never ask for it in the chat.
- STRIPE_KEY: Stripe test key for the billing tests
- DATABASE_URL
[/PROJECT SECRETS]
```

A description is user text: one line, at most 300 characters, validated on write. It is rendered after `: ` inside the block, so it cannot open or close a tag. The `funny_request_secret` hint is also in `THREAD_TOOL_INSTRUCTIONS`-style tool instructions, for threads without secrets.

### 6. No `secretRef` in this change

An opaque reference is only safer if a funny tool resolves it on the server. No funny tool takes a credential today (the MCP server settings are written by the user, not the agent). Adding a reference without a consumer would add a third delivery with no use. When such a tool exists (an agent tool that adds an MCP server, or a credential-injecting HTTP tool), it adds a `ref` delivery on the same table: a `saved` row that is never delivered to a runner and is consumed by that tool's server handler.

## Risks / Trade-offs

- [The agent can still read and print a delivered value] → Redaction keeps it out of stored output and the browser (best effort, as today), the system prompt tells the agent not to, and the settings and card text say the model can see what the agent prints. A proxy is the follow-up for high-value HTTP keys.
- [A prompt injection makes the agent ask for a secret it does not need] → Only the owner answers. The card shows the name, the reason and the thread. Decline is one click, and the decline follow-up forbids asking in the chat. Requests are limited (3 pending per thread, 20 per hour per user).
- [Secret files outlive their use on a runner that is offline when the thread is archived] → The runtime also sweeps files older than 24 hours at startup and every hour, independently of the server.
- [Saving from a card replaces an existing secret of the same name] → The card says so before saving.
- [Names in the prompt tell a prompt injection which keys exist] → `env` already shows them. A name is not a credential.

## Migration Plan

- One migration adds `project_secrets.description` (nullable) and the `secret_requests` table, in SQLite and PostgreSQL.
- Runner and server deploy independently. An old runner does not offer the tool and ignores `description`. A new runner talking to an old server starts without secret files (the same refusal fallback `loadProjectSecrets` has).
- A new runner talking to an old server lists the tool, and the server refuses the operation: the tool answers "Could not ask the user for the secret". There is no capability probe (unlike the factory tools); add one if mixed versions last.
- Rollback: revert the runner (no tool), then drop the table. `description` can stay.

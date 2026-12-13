# Proposal

## Why

Project secrets (openspec `project-secrets`) reach an agent as environment variables, but the agent is never told they exist: it has to be reminded in the prompt, or it runs `env` and prints every value into the transcript. And when an agent needs a credential nobody configured, the only way to hand it over is to paste it into the chat, where it is stored in the thread's history, shown to every viewer and sent to the model.

## What Changes

- **Secret names in the system prompt.** At each agent start, the system prompt lists the names (never the values) of the project secrets that start actually receives, each with an optional description, and tells the agent to use them by name and not to print them.
- **Optional description per secret.** A project secret can carry a short description ("Stripe test key for `packages/billing` integration tests"). It is shown in settings and in the agent's system prompt.
- **`funny_request_secret`, a new `funny` MCP tool.** The agent asks the thread owner for a credential. A private card appears in the thread. The value the owner types there never enters the conversation, the stored messages, the realtime events or the model's context.
- **Two ways to receive the answer**, chosen by the agent:
  - **`secret`**: saved as one of the owner's personal project secrets (or a shared one, when the owner has `manage` and picks it). It reaches the agent as an environment variable from the next agent start, which the answer itself triggers.
  - **`file`**: written to an owner-only file outside the checkout on the thread's runner, removed after 24 hours or when the thread is archived. Meant for one-off commands (`tool login --token "$(cat "$FUNNY_SECRET_FILES_DIR/<id>")"`) and for scratch threads, which have no project.
- **The agent only learns the outcome.** The answer comes back as a follow-up from funny naming the variable or file, or saying the owner declined or the card expired.
- Both deliveries add the value to the thread's redaction set, as delivered project secrets already are.
- **Not included:** 1Password or other external secret providers, and opaque one-use references (`secretRef`) consumed by funny tools. funny has no tool today that takes a credential, so a reference would have no consumer. See design.md, Decision 6.

## Capabilities

### New Capabilities

- `agent-secret-requests`: An agent asking the thread owner for a credential through a private card, the rules for who may answer and when, the two ways the value is delivered, and the guarantee that the value never enters the conversation.

### Modified Capabilities

- `project-secrets`: Secrets gain an optional description, returned when they are listed. Agents are told the names and descriptions of the secrets they receive.

## Impact

- **Database:** `project_secrets.description` (nullable). A new `secret_requests` table (state machine, value encrypted with the keyring until it is delivered, then wiped), in both SQLite and PostgreSQL schemas plus a migration.
- **Shared:** `@funny/shared/contracts/project-secrets` (description), a new `contracts/secret-requests` contract, and new data operations in `runner-data-operations` (`data:secret_request_create`, `data:secret_request_take_value`) with scope rules.
- **Server:** `services/project-secrets.ts` (description, names in the delivery reply), a new `services/secret-requests/` (create, answer, expire, deliver, audit), the tRPC `secretRequests` group (answer / decline; owner only), and the answer follow-up through the thread follow-up path.
- **Runtime:** `agent-startup/system-prefix.ts` (`[PROJECT SECRETS]` block), a new `agent-secret-tools.ts` (`funny_request_secret`), the secret files directory, its cleanup, and `FUNNY_SECRET_FILES_DIR` in the agent's environment. Read-only threads do not get the tool.
- **Client:** the secret request card in the thread (`data/secret-requests/`), and the description field in `ProjectSecretsSetting.tsx` with its settings index entry.
- **Docs:** `openwiki` (agent execution) and the project-secrets settings text.

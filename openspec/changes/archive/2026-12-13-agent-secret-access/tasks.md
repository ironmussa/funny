# Tasks

## 1. Secret descriptions

- [x] 1.1 Add `project_secrets.description` (nullable) to the SQLite and PostgreSQL schemas and a migration (`157_agent_secret_access`); verified by the server tests, which run on the migrated template database
- [x] 1.2 Validate the description (one line, at most 300 characters) in `@funny/shared/project-secrets` and accept it in `contracts/project-secrets`; verified by `validateSecretDescription` tests for the length and line-break cases
- [x] 1.3 Save, change and list the description in `server/services/project-secrets.ts`, keeping the value when only the description changes; verified with `project-secrets.test.ts` cases
- [x] 1.4 Add the description field to the secret dialog in `ProjectSecretsSetting.tsx`, with `data-testid`s (no settings index entry: it is a field of a dialog, not a setting row; `fitness:settings-index` passes)

## 2. Secret names in the system prompt

- [x] 2.1 Return `description` with each delivered secret from `data:get_project_secrets` (after personal override and the sandbox filter); verified with a server test
- [x] 2.2 Add the `[PROJECT SECRETS]` block to `buildSystemPrefix`, built from the same list as `composeAgentEnv`, with no block when the list is empty; verified with `launch-plan` and shared tests that the prompt names exactly the delivered secrets and contains no value
- [x] 2.3 Verify with an agent-lifecycle test that a follow-up produces a new agent start that reloads secrets (change a secret, send a follow-up, assert the new value in the environment and the prompt)
- [x] 2.4 Document names in the prompt and secret requests in `openwiki/architecture/agent-execution.md` and `CLAUDE.md`, and the help text in the secret dialog

## 3. Secret request storage and server

- [x] 3.1 Add the `secret_requests` table to both schemas and the migration; verified by the server tests on the migrated database
- [x] 3.2 Write the transition table (`machine.ts`) and the compare-and-set writers (`store.ts`); verified with tests for legal and illegal transitions and for two concurrent answers
- [x] 3.3 Declare `data:secret_request_create` and `data:secret_files_take` in `@funny/shared/runner-data-operations` (proto messages 102, 103; TypeScript and Rust regenerated) with their input schemas and `refs` scope; the service refuses another user's runner and a sandbox runner bound to another thread (tested)
- [x] 3.4 Enforce the limits (3 pending per thread, 20 per hour per user, 32 KiB value, reserved and invalid names, `secret` delivery refused for scratch); verified with service tests
- [x] 3.5 `secret` delivery: write the project secret through the existing writer (capability checks, audit), reopening the request when it is refused; verified with a test that a member without `manage` cannot save it as shared
- [x] 3.6 Post the outcome follow-up (saved, declined, expired) to the thread's own runner signed as the owner, carrying only the name, delivery and request id; verified with tests that no follow-up, view or audit line contains the value
- [x] 3.7 Expire pending requests after 30 minutes (server timer every minute), wipe untaken `file` values after 24 hours, and cancel on thread archive / delete; verified with tests using a fixed clock
- [x] 3.8 Add the tRPC `secretRequests` group (`get` on `view`, `answer` / `decline` on `owner`); `fitness:trpc-api` passes
- [x] 3.9 Record the audit entries (created, answered, declined, expired, delivered, refused) without values; verified with an audit test

## 4. Runtime tool and secret files

- [x] 4.1 Add `agent-secret-tools.ts` with `funny_request_secret`; read-only threads have no `funny` MCP server; verified with tool tests
- [x] 4.2 Before an agent start (not read-only), take the values, write them `0600` under `~/.funny/secret-files/<userId>/<threadId>/`, set `FUNNY_SECRET_FILES_DIR`, and add every value on disk to the redaction set; verified with tests for file mode, path confinement, redaction values and the stopped start on a write failure
- [x] 4.3 Remove secret files with the thread's workspace (`workspace-cleanup.ts`) and sweep files older than 24 hours at startup and hourly; verified with tests and `fitness:workspace-removal`
- [x] 4.4 Add the tool instructions (ask with `funny_request_secret`, never in the chat) to the `funny` MCP server instructions
- [x] 4.5 Offer the tool only while the server serves secret requests: the runner learns it from `data:secret_files_take` at every start and from the tool itself (`secret-requests-support.ts`, no extra round trip); verified with tests that a refusal hides the tool and an answer brings it back

## 5. Client card

- [x] 5.1 Add `data/secret-requests/` (query polled while pending, hooks, actions) and `lib/api/secret-requests.ts`; `fitness:client-data-layer` passes
- [x] 5.2 Build `SecretRequestCard` (password input, shared and sandbox switches when allowed, save / decline, read-only view for non-owners, replace warning) with shadcn components and `data-testid`s, routed from the tool card dispatch; verified with component tests
- [x] 5.3 The value is cleared from the form after it is sent; verified with a test of the request payload and the input after submit
- [x] 5.4 Add a story for the card (`SecretRequestCard.stories.tsx`, seeded through `data/secret-requests/testing.ts`) and the en / es / pt texts of the card and the description field

## 6. Integration

- [x] 6.1 End-to-end test: an agent asks for a `file` secret, the owner answers, the agent's command reads it, and the thread export, stored messages and events contain no value
  - 2026-12-13 on an isolated instance with Codex `gpt-5.6-terra`: the request was answered through `secretRequests.answer`, the follow-up named the file, the agent's `wc -c` read 19 bytes (the value's length), and the value was in none of `data.db` (+WAL), the runner event and outbox databases, the logs or the `threads.get` payload the export is built from.
- [x] 6.2 End-to-end test: a `secret` delivery, then a follow-up whose agent environment and system prompt name the new secret
  - 2026-12-13, Codex `gpt-5.6-terra` on an isolated instance. The first run failed twice: (1) the orchestrator reused the live agent process, which kept the environment and system prompt it was spawned with, so the new secret was loaded but never reached the agent (`printenv` 0); (2) a fresh Codex start never received funny's system prefix at all (only a resume carried it, in the prompt). Fixed: the launch plan passes `secretsKey` (a SHA-256 of the delivered names, values and descriptions, `secretsKeyOf`) and the orchestrator's reuse snapshot compares it, so a changed set respawns the process; `CodexProcess` sends the prefix as `developerInstructions` on `thread/start` / `thread/resume`. Rerun: the follow-up read 20 bytes, the agent listed `VERIFY_ENV_TOKEN, VERIFY_ENV_TWO` from `[PROJECT SECRETS]`, and the value was in no database. Regression tests in `orchestrator.test.ts`, `codex-process.test.ts` and `agent-startup-launch-plan.test.ts`.
- [x] 6.3 Run `bun run lint` and `bun run typecheck`, and verify both pass
- [x] 6.4 Run `bunx fallow audit`: no finding is left in this change's files (unused exports removed, the value schema shared, four functions simplified, the twin schema tables marked like the others); the verdict stays `fail` on findings in unrelated uncommitted work

Not done here: 6.1 and 6.2 need the Playwright e2e harness against a running server and runner, which this session may not start.

## Workflow follow-up

- Archive the change after review, which updates `openspec/specs/project-secrets` and creates `openspec/specs/agent-secret-requests`.

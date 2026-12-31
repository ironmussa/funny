# Threads, worktrees, scratch threads, and sharing

A **thread** is one running conversation with a coding agent. This page covers the domain rules that make threads behave differently depending on mode, ownership, and sharing level. These rules are deliberately centralized behind a small number of predicate modules — do not scatter ad-hoc `if` checks for them elsewhere in the code.

## Thread modes

- **`local`** — the agent runs directly inside the project's working directory.
- **`worktree`** — a dedicated git worktree + branch is created for the thread (`packages/core/src/git/worktree.ts`), so parallel threads never collide on a checkout. This is the mechanism the whole product name leans on ("run coding agents in parallel across isolated git worktrees").

## Scratch threads

A **scratch thread** is a lightweight, projectless thread for throwaway work ("bounce ideas / try a regex / sketch code") — it reuses the same chat/tool-call/WebSocket pipeline as a normal thread but has no project, no git, and no worktree.

- **DB shape:** a `threads` row with `is_scratch = 1`; `project_id` is `NULL` (the TS type uses `projectId: string` with `''` as the boundary sentinel).
- **Working directory:** `~/.funny/scratch/<userId>/<threadId>/` on the runner, created lazily on first agent start and removed with `rm -rf` on thread delete.
- **Always `mode = 'local'`** — worktree mode is rejected for scratch threads with `400 scratch-thread-must-be-local`.
- **No git, ever** — `/api/git/:threadId/*` returns `400 git-not-allowed-for-scratch` for any scratch thread; the client hides the review pane, diff, commit, push, and PR affordances accordingly.
- **Per-user isolation** — each user only sees their own scratch threads; cross-user access returns `404`.

**Single source of truth — verified still present in the current tree:**

- **Runtime:** `packages/runtime/src/services/thread-context.ts` (plus a newer `thread-context-builder.ts`) exports `resolveThreadCwd(thread, project)`, `canDoGitOps(thread)`, `scratchPathFor(userId, threadId)`.
- **Client:** `packages/client/src/lib/thread-variant.ts` exports `isScratch(thread)`, `canDoGitOps(thread)`, `canShowPowerline(thread)`, `canConvertToWorktree(thread)`, `canFetchGitStatus(thread)`, `getThreadRoute(thread)`, `getSidebarBucket(thread)`.

When you find a new axis of divergence between scratch and normal threads, add a predicate to one of these two modules — not a call-site `if (thread.isScratch)`.

**What scratch threads do not have:** a per-project entry point, a "promote scratch → project" action, or sharing with a team. Templates and automations are allowed at the type level but not offered in the compose UI. `Thread.isScratch` is optional at the type level (the column is NOT NULL with default 0). On thread delete the server asks the runner's `DELETE /api/threads/:id/scratch` (`runtime/routes/thread-workspace.ts` → `services/workspace-cleanup.ts`), which derives the folder from the caller's signed identity; a user's storage cleanup policy can also remove inactive scratch folders (`POST /api/threads/scratch-cleanup`).

## Thread creation flow

Creating a thread spans the server and the runtime.

- **Server** (`packages/server/src/modules/threads/`) normalizes the request and enforces scratch invariants before any I/O. Errors are checked in this order: `scratch-thread-cannot-have-project`, then `scratch-thread-must-be-local`, then `projectId is required`. The server then resolves **the authenticated user's own** runner. There is never a fallback to another user's runner. It forwards the payload with a signed identity (unknown fields pass through unchanged), registers the returned thread in the central DB, and caches the thread→runner route. The runtime's branch value wins over the request's branch. The legacy `__default__` runner skips registration and caching.
- **Runtime** (`packages/runtime/src/services/thread-service/`) does the actual creation: DB row via the data channel, worktree/branch, and agent start.

### Worktree preparation

A new worktree thread is answered at once in `setting_up`. Its first prompt is already stored, and the sidebar Activity list shows it. The worktree is prepared in the background, then the thread moves to `pending` and the agent starts. Every flow that gives a thread a new worktree (new thread, idle thread started later, convert to worktree) calls `prepareWorktree` (`thread-service/worktree-preparation.ts`). It runs the checkout (`createWorktree`), then `setupWorktree`: ports, `.env` copies and the `.funny.json` `postCreate` commands, which are best-effort.

A backlog worktree thread has no worktree until it first starts, from the board (a move to In progress) or with its first message. Both go through `startInFirstWorktree` (`thread-service/first-worktree.ts`): the message is saved and answered first, the thread shows `setting_up`, and the agent (or a `!command`) runs once the worktree is ready. A worktree that cannot be made fails the thread.

- **Reading `.funny.json`.** It is read from the project's main checkout (never the worktree's branch) through `loadProjectConfig` (`@funny/core/ports`), which judges it with `checkFunnyProjectConfig` (`@funny/shared/funny-config-schema`). An **error** (bad JSON, a wrong type in a strict key) makes funny ignore the whole file: setup shows a failed `config` step ("`.funny.json` is ignored: `postCreate[1]`: …") and counts it as a setup error, so a `requireSetup` thread fails instead of starting in an unprepared worktree. A **warning** (an unknown key, with a "did you mean" for a case slip; a malformed `worktree`; an invalid `worktree.exclude` entry; a `setup` value out of range; a blank command) shows on the `config` step and the rest of the file runs. The settings form refuses to save over a file with errors (409, naming them) rather than replacing it. Check a file by hand with `bun scripts/check-funny-config.ts [file]` (the pre-commit hook runs it on a staged `.funny.json`). Editors complete and check it through its JSON Schema, `packages/shared/funny.schema.json` (`"$schema"` in the file), generated from the zod schema by `bun scripts/generate-funny-config-schema.ts`; a test and the pre-commit hook fail when it is out of date.
- **Ports** (openspec `agent-ports`). Each `portGroups` entry gives a new worktree a free port from its `basePort` up, different from its siblings'. The setup records them in the worktree's git directory (`funny-ports.json`; not in the checkout, gone with the worktree). Its agent, `funny_run_command` commands, checks, `!cmd`, setup and startup commands and terminals get each port under the group's `envVars` (`worktreePortEnv`, `@funny/core/ports`), below project secrets and the agent profile, and the agent's system prompt names them in a `[PORTS]` block. The project's own checkout, a project with no `portGroups` and a worktree from before this change get none. Give `basePort` a value the main checkout does not use, since a worktree may take it. What funny itself listens on (`PORT`, `HOST`, `VITE_PORT`, …) never reaches a project's command (`isFunnyOwnEnv`). The `pi` provider runs in the runner's process, so funny gives it shell tools with that same environment (`core/src/agents/pi-shell.ts`).
- **`envFiles`.** Each listed file is copied from the main checkout into the new worktree. With `portGroups`, the group variables a file holds (or every one, for a file the main checkout does not have) are replaced by the worktree's ports below a `# === Funny Port Allocation ===` marker; a file holding none of them, or any file when there are no `portGroups`, is copied as it is, unless the worktree already has it (tracked, or kept from a reused worktree's earlier setup). A path that leaves the checkout (absolute or with `..`) is skipped.

- **Setup queues** (openspec `worktree-setup-queue`). Each `postCreate` command waits for a place in its project's queue on the runner (`commandQueues`, `@funny/core/ports`), keyed by the project's real path and the queue name: at most the queue's limit run at once, the rest in arrival order, shown as a `queue:<cmd>` step ("Waiting for setup (2nd in queue)"). The checkout, ports, `.env` and Claude assets never wait. A string entry uses the `setup` queue; `{ "cmd": "...", "queue": "install" }` names another. The regression proof's setup commands and `funny_run_checks` (queue `checks`, background runs hold their place until their job ends) use the same queues. In memory: a runner restart forgets the waiters.
- **`.funny.json` `checks`** (openspec `declared-checks`): the command `funny_run_checks` runs per kind (`test`, `typecheck`, `lint`, `format`, `build`, `verify`), a string or `{ command, scope?, filter?, queue?, secrets? }` (`queue: false` skips the `checks` queue; `secrets` names the project secrets the command gets), instead of what it detects. Unlike the rest of the file it is read from the thread's own checkout, as `package.json` scripts are, since the script it names is the branch's. Read it only through `declaredChecks` (`@funny/shared/checks`). A wrong entry is a warning, never an error. Reference and the test events any command can print: [visualizer-plugins.md](../../docs/visualizer-plugins.md#declaring-a-projects-checks).
- **`.funny.json` `setup`**: `concurrency` (the `setup` queue, 1–16, default 2), `timeoutMs` (per command, 10 000–1 800 000, default 120 000), `retries` (0–3, default 1; a retry keeps the place) and `queues` (limits of named queues; `checks` defaults to 2, others to 1). A value out of range falls back to its default (`resolveSetupSettings`), never discarding the file. Read `postCreate` only through `postCreateCommands`.
- **Sparse worktrees** (openspec `worktree-sparse-checkout`). A `.funny.json` `worktree.exclude` list leaves large tracked folders out of every worktree `createWorktree` makes (new thread, convert, restore, the Worktrees panel):

  ```json
  { "worktree": { "exclude": ["production/qa/", "design/art/", "*.mp4"] } }
  ```

  Entries are gitignore patterns relative to the repository root. The checkout is `git worktree add --no-checkout`, then `git sparse-checkout set --no-cone --stdin` with `/*` and one `!/<entry>` per entry (patterns never reach git as arguments), then `git read-tree -mu HEAD`; always the git CLI, never gitoxide, and the `post-checkout` hook does not run. The step shows as `worktree:sparse` ("Sparse checkout: N paths excluded"). An empty, absolute, `..`, `-`/`!`-prefixed or multi-line entry is ignored and named in that step; a malformed `worktree` key reads as absent and keeps the rest of the file. A failed sparse step fails the creation and rolls it back (folder, registration, new branch); there is no fallback to a full checkout. The excluded files stay in the index, in every commit and push, and status and diffs (native or CLI) do not show them. An agent in a sparse worktree gets a `[SPARSE CHECKOUT]` block listing the paths, read from the checkout (`git sparse-checkout list`), not the config; it brings one back with `git sparse-checkout add <path>`. Existing worktrees, the main checkout, the regression proof's temporary checkout and sandboxes stay full. Needs git ≥ 2.35; it turns on `extensions.worktreeConfig` in the repository, so each worktree keeps its own sparse setting. The `.git` folder is not smaller: that is history, not checkout.

- **Required setup and held agent.** `requireSetup` on `POST /api/threads` fails a new worktree thread whose `postCreate` still fails after its retries (stored `worktree:created` with `ok: false` and "Worktree setup failed: …") instead of starting its agent; without it the setup stays best-effort. `holdAgent` (implies `requireSetup`) prepares the worktree and leaves the thread `idle` without storing the prompt; its first message starts the agent. `GET /api/threads/:id/setup-status` answers where a preparation stands (`creating`, `queued` with queue and place, `running`, `done`, `failed`, `unknown` after a restart). A thread deleted while its setup waits runs no command.

- **Location.** By default, `<parent>/.funny-worktrees/<project>/`, next to the project. With `FUNNY_WORKTREE_ROOT` set on the runner, new worktrees go to `<root>/.funny-worktrees/<project>-<hash of the project path>/`. The hash keeps two same-named projects apart, because `pruneOrphanWorktrees` deletes every folder of a base that the project's git does not register. Worktrees made before the setting stay valid: containment checks, prune, port de-duplication, file and PTY scopes all use `getWorktreeBasePaths` (current base plus the sibling one). Use it when projects live on a slow mount (NTFS over FUSE, a network share): the checkout and `bun install` then run on a local disk, and Bun hardlinks from its cache instead of copying every file.
- **Removing a folder in use.** A dev server an agent left running can hold a file of the worktree open. Before a removal (a thread's cleanup and the orphan prune), `stopLeftoverProcesses` (`runtime/services/leftover-processes.ts`, Linux only) ends the processes whose working directory is inside the folder and whose environment has `FUNNY_THREAD_ID`: SIGTERM, then SIGKILL after 3 s. The user's own processes have no such mark and are left alone. The folder is then deleted with `removeTree` (`core/git/remove-tree.ts`), which tries each entry once and fails when something is left. Bun's recursive `rm` lists a folder again until it is empty, and on an NTFS disk through FUSE a deleted open file comes back as `.fuse_hidden…`, so it never ended there. The native removal fails at once in that case but has already unregistered the worktree, which leaves an orphan folder for the prune.
- **Orphan folders.** `GET /api/worktrees` waits for `git worktree prune` only. `pruneOrphans` deletes the folders in the background, one run per project, asks git again before each one, and leaves a folder it could not remove alone for 10 minutes (a warning in the log).
- **Telemetry** (Abbacchio, channel `funny-runtime`). One trace per preparation:
  - The `worktree.prepare` span has attributes `flow`, `outcome`, `worktree.root_configured`, `create.ms`, `post_create.ms` and `post_create.errors`.
  - Its children are the `worktree.create` and `worktree.post_create` phase spans, plus one `worktree.setup.step` span per progress step (`step` = `worktree:create`, `ports`, `cmd:bun install`, …).
  - The histograms `worktree.prepare.duration` and `worktree.setup.step.duration` are in ms.
  - Summarize them with `bun scripts/analyze-worktree-setup.ts`.

Remote creation and registration are not atomic. If the registry write fails after the runner succeeds, the request returns `502 Thread creation failed` and is not retried. The use case is `makeCreateThread` (internal to the module, defined in `modules/threads/application/create-thread.ts`). Production wiring is `composeCreateThread` in `modules/threads/composition.ts`. See the [architecture overview](../architecture/overview.md#server-feature-module-pilot-modulesthreads).

### A worktree whose checkout is gone

A worktree thread can lose its checkout (removed by hand, by a cleanup of a merged branch or of a thread moved to Done, or by another tool) while the thread stays. openspec `missing-worktree-state` decides what the user sees and can do:

- **One state, decided on the runner** from the repository (`readThreadWorktreeFacts` in `@funny/core/git`, `decideWorktreeState` in `@funny/shared/worktree-state`, `services/thread-service/worktree-recovery.ts`): `present`; `restorable` (the branch exists, locally or on `origin`); `integrated` (branch gone, its last commit's changes in the base: ancestor or squash, `isCommitInBase`); `lost` (not in the base; `recoverable` when the commit is still in the repository); `unknown` (branch gone and no recorded commit). It is computed when asked (`GET /api/threads/:id/worktree-state`, owner only) and never stored.
- **The recorded head.** At every turn end a handler writes `refs/funny/thread-heads/<threadId>` (not pushed, keeps the commit alive). `cleanupWorkspace` drops it only for `thread-archived` / `thread-deleted`.
- **Actions** (`POST /api/threads/:id/worktree/restore` and `/continue`, owner only; each re-reads the state and answers 409 for one it no longer allows): Restore worktree and Recover commits recreate the worktree at the thread's recorded path (`createWorktree`'s `worktreePath` option, after `git worktree prune`), so the agent's session resumes. A thread whose path was cleared (below) gets a new path, and a new branch name when its branch name was cleared too; its next start rebuilds the context; Continue in a new worktree creates a new branch from the base and points the same thread at it (`worktree-convert` context recovery).
- **Integrated → done once:** the client calls `threads.settleIntegrated`; the server moves the thread to `done` through `setStage` unless it is archived, in `done`, or has been in `done` before. Nothing is restored or archived on its own.
- **A cleared path.** When funny removes a worktree itself (storage cleanup, archive, a move to Done) the server clears the thread's `worktree_path`, and its `branch` when that went too. `isWorktreeRemoved` (`@funny/shared/worktree-state`) tells such a row from one whose worktree is still to come (`idle`, `setting_up`, `pending`) and from a sandbox thread. The runner and the client both ask it; its status is not requested from the runner.
- **A read-only thread** (`isReadOnlyThread`, from `Thread.readOnly`) is never made writable. The notice, the label over its composer (`ReadOnlyThreadNotice`) and each issue of an automation's answer card (`OpenedIssueActions`) offer **Continue in a new thread**: `useContinueInNewThread` opens the composer of a normal thread in worktree mode with the issue and a link to the first thread. The card also sends an open issue to the factory, with the Issues tab's dialog.
- **The UI** decides "missing" in one place, `isWorktreeMissing` (`lib/thread-variant.ts`), from the thread's row (`isWorktreeRemoved`) or the git status the runner answers (`worktreeMissing: true` in the bulk status and from the `409 worktree-missing` of a thread's status). `MissingWorktreeGate` replaces the composer with `MissingWorktreeNotice`; Changes and History show `NoWorktreeState`; the branch chip is dimmed without numbers and the thread row shows a `FolderX` icon, except for a worktree funny removed itself or a done thread (`rowReportsMissingWorktree`): the row keeps its pull request. A follow-up to such a thread is refused with `409 worktree-missing`.

## The Git state of a folder

Threads that work in one folder share what is uncommitted there, so it is read once and shown once (openspec `git-repository-per-checkout`, [ADR 0004](../../docs/adr/0004-one-git-state-per-checkout.md)). The client's half is `data/git/`; this is the runner's.

- **One scan.** `getCheckoutScan(cwd)` (`packages/core/src/git/checkout-state.ts`) gives the changed files and their lines; the status, the uncommitted line counts and the list in Changes are read from it. Requests at the same time share a scan, and an answer is kept until a Git write in that folder (each one raises its write generation) or for a second, then shown once more while a new scan runs. `fitness:client-git` fails on a scan that goes around it.
- **After a change funny made that is not a Git write** (a hook that rewrites files, an edited `.gitignore`) call `invalidateCheckout(cwd)`: the last scan is dropped, and the next read waits for one started after the change.
- **When files changed by themselves** (an agent's edit, seen by a tool call or the file watcher) read with `fresh: true`, as the status refresh does (`emitGitStatusForThread`). It waits for a scan of its own and only marks the last one as old: until the new scan ends, the Changes list gets the last one at once (up to 5 minutes old, and never from before a Git write), and is told once if its list was wrong. If the scan fails, the last one stays and the next read tries again.
- **The pull request comes later, on its own.** The status refresh (`emitGitStatusForThread`) sends `git:status` as soon as the scan ends, with the last known pull request of the branch, and never waits for GitHub. Without a fresh answer it looks the branch up in the background and sends a second `git:status` with `prOnly: true`, which sets or clears the pull request and leaves the counts alone; a failed lookup sends nothing. When no answer young enough to show is known, the first message says `prUnknown`, and the client keeps the badge it has. Only a caller that decides something from the answer (`isMergedByPullRequest`) waits for `getPRInfoCached`.
- **Pull request answers are kept across restarts** in `<data dir>/pr-info.db` (`services/pr-info-store.ts`: readable only by its owner, no token, the 10,000 newest answers). One from before a restart is a last known answer, never a fresh one: it is looked up again, `getPRInfoCached` never returns it unconfirmed, and unless it is merged it is not shown as a badge after 30 minutes. The commit graph with merged branches hidden uses it however old it is, so it waits (up to 1.5 s) only for a branch that never had an answer, whose lookup is asked apart from the others. `invalidatePRInfo` drops it there too. A file that cannot be read is replaced or left out with a warning.
- **Compared with its base.** Commits and base lines belong to a branch and its base, so two threads in one folder with different bases get different ones; `reuseCommittedSummaries` keeps them by the two commits.
- **Notices.** `git:status` and `git:refs-updated` carry `checkouts: [{ key, changed }]`, keys from `@funny/shared/git-checkout`, and the client reads again only what it shows of those folders. The field is absent when any folder may be concerned (moved refs): then everything shown of the project is read again. The server takes it out of the copy a sharee gets, since a key can hold the owner's path.

## Thread fork flow

`POST /api/threads/:id/fork` and `POST /api/threads/:id/fork-and-rewind` run the same server sequence as creation, as the `makeForkThread` use case in `packages/server/src/modules/threads/` (wired by `composeForkThread`):

1. `requireThreadOwner` loads the source thread for the authenticated owner. Another user's thread is a `404`; nothing reaches a runner.
2. The server resolves **the owner's own** runner through the source's project. There is never a fallback to another user's runner. No online runner is `502 No online runner found for this project`.
3. The request body is forwarded to the runner **byte-for-byte**, with a signed identity. The server does not parse or validate it; the runtime's `forkThreadSchema` / `forkAndRewindSchema` do.
4. A non-OK runner response is returned with the runner's status. The two variants format the error differently and the client depends on both: `fork` returns `{ error: <runner error message> }`; `fork-and-rewind` returns `{ error: "Runner error: <raw body>" }`.
5. The new thread is read from the runner's response — top-level for `fork`, under `thread` for `fork-and-rewind` — and, when it has an id and the runner is not `__default__`, registered in the central DB and cached for routing. Registration fields (`title`, `model`, `mode`, `branch`) come from the response, `projectId` from the source, and `isScratch` is always `false` (preserved legacy behavior; see the open question in `openspec/changes/modularize-thread-fork/design.md`).
6. The runner's full body is returned with `201`. A `null` body is returned as `201 null` and nothing is registered.

Remote fork and registration are not atomic. Any failure after the runner call (malformed JSON, registry, cache) is `502 Thread fork failed` or `502 Thread fork-and-rewind failed` and is not retried. The route tests in `packages/server/src/__tests__/routes/threads-runner-proxy.test.ts` pin this contract per variant.

## Team sharing: roles, capabilities, and the "steer" exception

funny has two deployment shapes: **local** (everything on one machine) and **team** (a central server coordinates multiple users, each with their own runner). In team mode, thread owners can share a thread with project members. `packages/shared/src/auth/roles.ts` defines the canonical model:

```text
Role rank:      viewer (0)  <  commenter (1)  <  contributor (2)  <  admin  <  owner
Capability:      view          comment            steer
UI label:       "Viewer"      "Commenter"         "Editor"
```

- **`view`** — read the thread and existing comments.
- **`comment`** — read + post comments.
- **`steer`** — read + comment + send follow-up messages to the agent (displayed to end users as **Editor**). Git write actions (commit, push, PR creation, stage, destructive ops) always stay owner-only, regardless of share level.

### Project access

Threads are private; projects are shared workspaces. The unified authorizer (`packages/shared/src/auth/authorizer.ts`) gives a user a role on a project when they are:

| Who                                                             | Role          | Can                                                           |
| --------------------------------------------------------------- | ------------- | ------------------------------------------------------------- |
| The creator                                                     | `owner`       | everything, including delete                                  |
| A collaborator (`project_members`, role `admin`)                | `admin`       | view + `manage` (members, startup commands, project settings) |
| A collaborator (role `member`)                                  | `contributor` | view                                                          |
| A member of an org the project is shared with (`team_projects`) | `viewer`      | view                                                          |

Org sharing never reaches the project's threads — those still need an explicit thread grant. Server routes declare the capability they need with `requireProjectAccess(capability)` (`packages/server/src/middleware/project-access.ts`, wired in `lib/server-authorizer.ts`); runtime routes use `requireProject` / `requireAccessibleProject` (`packages/runtime/src/utils/route-helpers.ts`, `routes/github/helpers.ts`). A caller with no role gets the same `404 Project not found` as for a missing id, so foreign projects stay invisible; a caller who can see the project but lacks the capability gets `403`. Runner settings (`project-runner-settings.ts`) stay owner-only, since they pin the owner's own runners.

### Runner isolation, and the one exception

**Requests are only ever routed to the runner belonging to the requesting user.** A user's runner is never substituted with another user's runner, even if that other runner is online — this is a hard tenant boundary, because a runner has access to that user's filesystem, git credentials, and environment. If a user's own runner is unavailable, the server returns `502`; it does not fail over to a different runner.

The **one intentional exception** is steer-share delegation: a thread shared at the `steer` level lets a non-owner sharee send follow-ups (`POST /:id/message`) and read git (`status`/`diff`/`log`) — on the **owner's** runner. This is allowed only because every one of these conditions holds simultaneously (confirmed in `packages/server/src/middleware/proxy.ts` and `packages/shared/src/auth/roles.ts`):

1. The crossing is gated by a **fixed allow-list** of routes — a steer sharee reaches nothing else (no stop/approve/upload/rewind/convert/fork/tool-calls, no git write, never the owner's GitHub token).
2. The crossing happens in `middleware/proxy.ts` only _after_ thread-share authorization has already loaded and checked the grant, then resolves the runner by `thread.userId` (the owner) — never a blind fallback.
3. Every crossing emits an audit record (`share.steer_delegation`, per `packages/server/src/lib/audit.ts`).
4. The runtime re-authorizes the request via a **signed** `shareLevel` / `onBehalfOfThread` claim in the forwarded identity, because the runtime itself has no database to look up the grant (`packages/shared/src/auth/forwarded-identity.ts`).

Do not widen this allow-list or relax any of the four conditions without treating it as a security-sensitive change.

### Fork ownership evidence

Both fork variants retain owner middleware and reuse its loaded thread. The shared
handler copies and freezes the authenticated actor and authoritative source, names
them inside `withForkInputs`, and obtains `ThreadOwnedBy` from the pure checker.
The fork command requires evidence for those exact named values. Failed issuance
returns `404 Thread not found` before runner resolution or other effects, with no
additional thread fetch. View and steer grants do not grant fork ownership.

The use case unwraps checked values only when invoking its trusted adapters.
Evidence never enters request bodies, signed identity, HTTP/gRPC messages,
registration or routing caches. The proof protects typed application callers;
runtime authentication, signed-identity verification and remote validation remain
necessary. Request-local snapshots do not solve ownership races or remote fork /
registration atomicity.

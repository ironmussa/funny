# packages/core — CLAUDE.md

Pure logic shared by the server and the runner: git operations (`git/`), agent processes (`agents/`), port allocation (`ports/`), the GitHub gateway and App client (`github-api/`, `github-app/`). No HTTP server or database code. Paths without a package are under `packages/core/src/`.

**Every fallible function here MUST return `Result<T, E>` / `ResultAsync<T, E>` (`neverthrow`). No raw `throw` in new code;** wrap a library that throws at the boundary with `Result.fromThrowable` / `ResultAsync.fromPromise`.

## Git (`git/`)

- **Run every git command and one-shot process through `git/process.ts`:** `gitRead`, `gitWrite`, `gitNetwork` (push / pull / fetch) and `execute`, cross-platform, with concurrency pools. The other files are one per operation (`status.ts`, `diff.ts`, `log.ts`, `stage.ts`, `commit.ts`, `branch.ts`, `stash.ts`, `remote.ts` for push / pull / merge, `worktree.ts`, …), exported from `git/index.ts` (`@funny/core/git`).
- **Native module:** `git/native.ts` loads the optional in-process git module (`packages/native-git`). Callers fall back to the git command when it is missing.
- **Fetch and pull only through `process.ts`:** there they run with git's automatic maintenance off for that process (`NO_AUTO_MAINTENANCE`), and the folder is noted as in use. A command started any other way notes its folder itself (`workIn`, `@funny/core/git/working-folders`), or the runner's `git gc` can start beside it. The rule is "`git gc` runs when funny chooses" in [packages/runtime/CLAUDE.md](../runtime/CLAUDE.md).
- **GitHub token and git:** `githubAuthEnv` (`git/github-auth-env.ts`) sends a token to `https://github.com/` only. Do not add an unscoped header or an askpass script.
- **Files a branch brings are not trusted.** A write into a checkout goes through `resolveInCheckout` (`git/checkout-path.ts`), since a tracked link can lead anywhere; a virtual environment git tracks is not activated (`env/venv.ts`).
- **Deleting a folder:** `removeTree` (`@funny/core/git`), never `rm({ recursive: true })`: on an NTFS/FUSE disk Bun's `rm` never ends while a process holds a file open. Removing a worktree or a branch belongs to the runner's `workspace-cleanup.ts` alone (`fitness:workspace-removal`).
- **Sparse worktrees:** `createWorktree`'s `sparseExclude` comes from `worktreeSparseExclude` (`@funny/core/ports`), with patterns validated by `sparseExcludePatterns`. Worktree ports (`worktreePortEnv`) and setup queues (`commandQueues`) are in `ports/`; their rules are in [packages/runtime/CLAUDE.md](../runtime/CLAUDE.md).
- **`gh` CLI:** `git/github.ts` wraps `gh` for pull requests and repository operations. PR lookups with a token are in `git/github-pr-api.ts`, through the gateway (below).

### One scan per folder

A folder's status, uncommitted lines and changed files come from one scan, kept by `getCheckoutScan` (`git/checkout-state.ts`).

- Do not scan a folder another way (`fitness:client-git`), and keep no second copy of the answer.
- **After funny changes files:** a git write through `gitWrite` makes the next read fresh. After funny changes files any other way call `invalidateCheckout(cwd)`, which drops the last scan, so the next read waits.
- **When files changed by themselves** (an agent's edit, a status refresh: `emitGitStatusForThread`), do not call it: read with `fresh: true`, which waits for a new scan and only marks the last one as old, so other readers get it at once and are told (`onChanged`) when it was wrong.
- **Events name folders:** a `git:status` / `git:refs-updated` event names the folders that changed (`checkouts`, built with `changedCheckouts` / `changedProjectFolder`), and the server removes them from what a sharee gets.

## GitHub API gateway

Every request a funny process sends to GitHub's API (REST and GraphQL) goes through one gateway, `githubGateway` in `github-api/` (`@funny/core/github-api`).

- **What it does:** it shares concurrent GETs of the same thing, keeps answers and confirms them with their ETag (a 304 costs no rate limit), and reports each call to its listeners (the runner's `routes/github/gateway-telemetry.ts`: `github.api.calls` by route and outcome).
- **Rate limits:** it stops a rate-limited credential until the time GitHub named and then lets one read probe (`rate-limit-gate.ts`, a pure transition table per credential and rate-limit resource). Writes are never refused there. A POST that only reads sets `reads`, so it waits out a rate limit like a GET.
- **Timeouts:** every call ends with a timeout. A read GitHub does not start to answer within 10 s is asked once more; a write never is.
- **Callers build on it, never beside it:** the runner's routes through `githubApiFetch` / `githubGraphQL` (`runtime/routes/github/helpers.ts`; `token: null` asks anonymously), the issue factory and the GitHub App through `createRepoGithub` / `createGithubRest` / `createGithubFetch` (`@funny/core/github-app`). `fitness:github-gateway` (in `bun run lint`) fails on `api.github.com` named anywhere else.
- **A caller chooses a `ReadPolicy`, not a cache.** The runner's panels poll, so they take a 12 s fresh window, keep a "not found" as long, and show the last answer while GitHub is unreachable or the token is limited. The factory acts on what it reads, so it asks every time and never gets a stale answer (`serveStale: false`); only what cannot change (a file at a full commit SHA, why a check that ended over 5 minutes ago failed) is asked once (`IMMUTABLE_READ`). Do not add a `Map` of GitHub answers or an in-flight map at a call site: pass `freshMs` / `negativeMs` for that read.
- **Answers are keyed by a hash of the credential:** one token's answer is never given to another. A caller that injects its own `fetch` (tests) gets one gateway per `fetch`.
- **PR lookups** (which PR a branch has: thread status, commit graph, auto-cleanup) go through it as GraphQL queries (`git/github-pr-api.ts`).
  - **Where a project is asked** is decided by `runtime/services/pr-lookup-source.ts`: the repository `gh` would pick in the checkout (`gh repo set-default`, else `upstream`, `github`, `origin`) with the caller's token or gh's login; `gh` itself only for a repository off github.com or without any token.
  - **One caller:** `runtime/services/pr-info-cache.ts` (batching, backoff, invalidation). It keeps the answers across restarts (`pr-info-store.ts`, `<data dir>/pr-info.db`) as last known answers: one is never fresh, and nothing is decided from it, until it is looked up again.
  - **A status refresh never waits for a lookup:** the pull request follows in a `prOnly` `git:status`.
- **Not on it yet:** the other `gh` CLI calls of `git/github.ts` (`gh pr view` / `diff` / `review` / `create`, `gh repo create`), which share neither its kept answers nor its cooldown.
- **GitHub App (`github-app/`):** the App JWT, the repository-scoped installation token issuer, the in-workspace token writer and the pull request follow-up (`createPullRequestCi` over `createRepoGithub`) are shared by sandbox threads and the issue factory. Who gets a token, and with which cap, is the server's decision ([packages/server/CLAUDE.md](../server/CLAUDE.md)).

## Agents (`agents/`)

- **Providers:** Claude (SDK), Codex (app server), Pi (SDK), LLM API, and the ACP ones (Cursor, opencode, Antigravity, Grok). The registry is `agents/process-factory.ts`. An unknown provider id there falls back to Claude, so it refuses a retired one itself (`RETIRED_PROVIDERS`, `@funny/shared/models`).
- **What a provider is, is written once** (`PROVIDER_DESCRIPTORS`, `@funny/shared/provider-descriptors`; over its manifest for an ACP one): label, catalog, limits, setup, sign-in and capabilities. Lists derive from `PROVIDER_IDS`; common code asks a capability (`getProviderDescriptor(id)?.capabilities`), never a chain of ids, and an undeclared one counts as absent (external providers). A procedure of one provider stays in its class, and a security allow-list (`READ_ONLY_PROVIDERS`, `TOOL_LIST_PROVIDERS`) beside its rule. `fitness:provider-lists` fails on a list written by hand.
- **Read-only starts** (`readOnly`, `agents/read-only.ts`: Claude's OS sandbox, Codex's permission profile, every other provider refused) and **the tool gate** (`agents/claude-tool-gate.ts`, `agents/tool-approval.ts` `needsApproval`) implement rules stated in [packages/runtime/CLAUDE.md](../runtime/CLAUDE.md) ("Read-only threads", "Tool policy"). Read them before changing either: the order of the checks in the pre-tool hook is part of the rule.

### Claude Code executable

A runner uses the host's Claude Code, never a copy packaged with `@anthropic-ai/claude-agent-sdk` (openspec `claude-cli-from-host`). The SDK's platform packages are overridden with an empty stub in the root `package.json`, and `fitness:sdk-claude-binary` fails if one comes back.

- **One resolver:** `resolveClaudeExecutable` in `agents/claude-executable.ts` (`@funny/core/agents/claude-executable`) decides the executable for agent runs, helper generations, sign-in and `claude mcp`. Do not add a second resolver or call `Bun.which('claude')`.
- **Order:** `CLAUDE_BINARY_PATH` (set and missing is an error, never a fall-through), `claude` beside a standalone executable, the user's install (`PATH` without funny's own directory, then the usual locations), funny's own install in `<data dir>/provider-tools`. Without an explicit path, a candidate below `CLAUDE_CODE_MIN_VERSION` gives way to the next one that meets it.
- **Version read:** from `--version`, cached by the file's path, mtime and size, so a Claude Code that updates itself is seen at the next read.
- **Versions:** `packages/shared/src/claude-code-version.json` holds `pinned` (what server and sandbox runners install with `scripts/install-claude-code.sh`, and use through `CLAUDE_BINARY_PATH`) and `minimum` (the oldest version funny supports). A Claude model may declare `minClaudeCode` in the registry; a test fails while a model needs more than `pinned`.
- **Start rules** (`claudeExecutableForStart`, called in `sdk-claude.ts` before `query()`): no executable, a model above the executable's version, and a read-only thread below `minimum` or on an unreadable version each fail the start with a `ClaudeCodeStartError` the thread shows. Nothing is spawned and no other provider or model is tried. An unreadable version runs every model on an ordinary thread. Refusals count in `agent.start.refused` by `reason`.
- **Status:** Claude is available when an executable resolves, not when the SDK imports. The provider setup dialog shows its path, version, source, the old-version warning and the models it cannot run; the runner advertises those models (`unavailableModels`) and the picker leaves them out.

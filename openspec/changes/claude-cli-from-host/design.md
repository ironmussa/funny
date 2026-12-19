# Design

## Context

See proposal.md for the motivation. The facts that shape the approach:

- **Two resolvers.** `packages/core/src/agents/resolve-sdk-cli.ts` finds the SDK's platform package (or, in a standalone executable, `funny-assets/claude` then `PATH`) for agent runs and helper generations. `packages/runtime/src/utils/claude-binary.ts` finds the system `claude` (`CLAUDE_BINARY_PATH`, `PATH`, common locations) for provider detection, sign-in and `claude mcp`. They can and do return different versions.
- **The SDK's JavaScript is already bundled.** `packages/runtime/build.ts` does not list `@anthropic-ai/claude-agent-sdk` as external, and `dist/index.js` has no import of it. The root `dependencies` entry only makes a package manager fetch the platform package.
- **Claude counts as available when the SDK imports** (`checkClaudeSDK` in `provider-detection.ts`), whatever executable exists. The provider screen reports `bundled` in that case.
- **funny already installs Claude Code.** `provider-setup.ts` installs `@anthropic-ai/claude-code` under `<data dir>/provider-tools` with the runner's own Bun and prepends that directory to `PATH` (`activateProviderTools`).
- **Server and sandbox runners install the whole workspace.** Railway runs `bun install` then `scripts/build-runner-deploy.sh`; a sandbox runs `bun install --frozen-lockfile` in a checkout (`packages/sandbox/src/runner-install-script.ts`). Neither has a Claude Code of the user's.
- **A precedent for build-time tools.** The Railway build installs `weave-driver` into `packages/runtime/dist/tools`, and `scripts/start-railway-runner.sh` puts `dist/tools/bin` on `PATH`.
- **Checked while writing this design:** with Bun 1.5.0, a root `overrides` entry that maps an SDK platform package to a local empty package (`file:./…`) installs the SDK without the executable (72 MB of `node_modules` against 398 MB without the override, same dependency).

## Goals / Non-Goals

**Goals:**

- One function decides the executable, and every caller uses it.
- No install path downloads or keeps the SDK's platform packages.
- A deploy still fixes the Claude Code version of a server or sandbox runner.
- A too-old or missing executable produces a message a user can act on, at the provider screen and in the thread.

**Non-Goals:**

- An upper bound on the Claude Code version. A local runner runs whatever the user has (see Risks).
- Updating the user's own Claude Code. funny updates only its own install.
- Codex's bundled binary, and the size of the Railway image beyond the SDK packages.
- Changing how sign-in or agent execution profiles (`claudeConfigDir`) work: `~/.claude` is the same whichever executable reads it.

## Decisions

### 1. One resolver in `@funny/core`, returning path, version and source

`resolve-sdk-cli.ts` becomes `claude-executable.ts` with `resolveClaudeExecutable(): Result<ClaudeExecutable, ClaudeExecutableError>` where `ClaudeExecutable = { path, version: string | null, source }` and `source` is `'env' | 'beside-executable' | 'user' | 'funny'`. The error is `{ kind: 'missing', triedPath? }`. `claude-binary.ts` in the runtime is deleted; `provider-detection`, `provider-setup`, `mcp-service`, `utility-model` and `sdk-claude` call the core function.

It lives in `core` because `sdk-claude.ts` needs it and `core` cannot import `runtime`. It takes its inputs as a parameter object with defaults (`env`, the data directory, a `probeVersion` function), so tests build each case from temp directories without touching the real `PATH`.

Candidates, in order:

1. `CLAUDE_BINARY_PATH`. Set and missing is an error, never a fall-through: an operator who names a path wants that path.
2. `funny-assets/claude` beside a standalone executable (the existing offline route).
3. The user's install: `PATH` without funny's own `provider-tools/node_modules/.bin`, then the common locations `claude-binary.ts` lists today.
4. funny's install: `<data dir>/provider-tools/node_modules/.bin/claude`.

The user's install comes before funny's because it updates itself, and a copy funny installed once does not. `activateProviderTools` keeps prepending funny's directory to `PATH` (other providers need it); the resolver looks at that directory by name and skips it while scanning `PATH`, so the order does not depend on how `PATH` was built.

The returned path is the real path of the file (symlinks resolved): the SDK decides how to run the executable from the path it is given, and a package manager's `.bin` entry is a link.

_Alternative:_ keep two resolvers and make them agree. Rejected: the agreement would be a convention, and the two already drifted.

_Alternative:_ pick the newest of all candidates. Rejected: it runs every candidate's `--version` on each resolution and makes the choice hard to predict from the screen.

### 2. The minimum changes the choice once, not the order

With no `CLAUDE_BINARY_PATH`, the resolver returns the first candidate whose version is at or above `CLAUDE_CODE_MIN_VERSION`; if none is, the first candidate found. This is the "gives way" requirement. It keeps a user with an old system install working after one click on the provider screen's install action, without asking them to change their own install.

An explicit path is exempt: it is used even when old, and the status shows the warning.

### 3. Version probe, cached by file identity

`claude --version` runs once per `(real path, mtime, size)` with a 10-second limit, and its output is parsed to a semver triple. A version that cannot be read is `null`: the executable still runs ordinary threads, and read-only threads refuse it (decision 6). Keying the cache on the file's identity makes Claude Code's self-update visible at the next read with no watcher and no restart, which is what the status requirement asks for. `resetBinaryCache` callers (`/api/setup/status`, the install job) clear the same cache.

### 4. Two version constants, one file

`packages/shared/src/claude-code-version.json`:

```json
{ "pinned": "2.1.322", "minimum": "2.1.322" }
```

- `pinned`: what server and sandbox runners install. Starts at the version the SDK packages today, so the first deploy changes nothing about the Claude Code that runs.
- `minimum`: the oldest version funny supports. Starts at the same value: it is the version the read-only sandbox options were verified on.

Checked on the registry: `@anthropic-ai/claude-code@2.1.322` is published and its executable prints `2.1.322 (Claude Code)`.

A JSON file because three kinds of code read it: TypeScript (`@funny/shared`), the sandbox install script (a string built in TypeScript) and `build-runner-deploy.sh` (through `bun -e`, since the build image has Bun and may not have `jq`). A test asserts `pinned >= minimum`.

_Alternative:_ derive `pinned` from the SDK's `manifest.zst.json`. Rejected: nothing documents that file as part of the package's interface, and an SDK bump would then change the deployed Claude Code without a line in the diff saying so.

### 5. Models declare a minimum; the runner filters, the start enforces

`ModelDefinition` in `@funny/shared/models` gains an optional `minClaudeCode`. Two readers:

- **Offer:** the runner's provider listing (`/api/setup/status`, and the runner providers query the web client reads) drops Claude models above the resolved version and adds, per dropped model, `{ model, needs }` to the Claude provider entry for the message.
- **Enforce:** `sdk-claude.ts` checks the model against the resolved version before `query()` and fails the start with a typed error (`claude-code-too-old-for-model`) carrying the model, the needed version and the found one. This is the guarantee: the server-side lists that have no runner in hand (`public-api/threads.ts`, client-gpuix's labels) stay unfiltered, and an automation or a factory step can name any model.

A `null` version offers and runs every model: an unreadable version is not evidence that the executable is old.

The first minimums are filled only where the Claude Code changelog states one. A model without a stated minimum has none. Filled from the changelog's "Added Claude …" entries: Fable 5 `2.1.170`, Opus 5 `2.1.219`, Fable 5.1 `2.1.257`, Opus 5.5 `2.1.280`, Fable 5.2 `2.1.321`. A test fails while a model needs more than `pinned`.

The web client's picker does not read `/api/setup/status`: it reads `GET /api/providers`, which the server answers from what the runner advertised on register and heartbeat. The runner therefore advertises the dropped models (`unavailableModels`, beside `availableProviders`), the server keeps the well-formed entries per runner, and the picker leaves those models out of the Claude group.

_Alternative:_ one global minimum, the SDK's own version. Rejected: it refuses users whose Claude Code runs every model they use, and t3code's per-model range shows the finer rule is enough in practice.

### 6. Read-only threads refuse below the minimum

A read-only Claude start with `version === null` or `version < minimum` fails with `claude-code-too-old-for-read-only`. As built, the check is in `claudeExecutableForStart`, which `sdk-claude.ts` calls before `query()`, together with the missing-executable and model checks: the three need the resolved executable, and the orchestrator's provider refusal runs before a process exists, where resolving it would probe the host's Claude Code in every orchestrator test.

Ordinary threads start regardless; the provider status carries a `warning` field for the old version. This is the split the proposal states: the isolation of a read-only thread depends on options of the executable, so it fails closed; an ordinary thread on an old Claude Code is the user's own risk on their own machine.

### 7. Availability means an executable, not an importable SDK

`checkClaudeAvailability` reports `available` from the resolver's result. `providerSetupStatus` loses the `bundled` state for Claude (it stays for providers whose SDK really is the runtime, such as Pi): the states are `installed`, `missing`, `installing`, `failed`. The setup status gains `source`, `warning` and the dropped models. The thread-visible start error for a missing executable reuses the existing path in `routes/threads.ts` that recognizes the `CLAUDE_BINARY_PATH` message, now matched on the error kind instead of the message text.

### 8. Removing the SDK's platform packages

- **Published package:** `@anthropic-ai/claude-agent-sdk` moves from `dependencies` to `devDependencies` in the root `package.json`. The bundles inline its JavaScript, so `bunx funny` installs nothing of it. A test of the built bundle asserts it has no bare import of the SDK, so making the SDK external later cannot silently break the published package.
- **Workspace installs:** the root `overrides` maps each of the eight platform packages to `file:./scripts/stubs/empty-package` (a `package.json` and nothing else). The lockfile records the stub, so `bun install --frozen-lockfile` in a sandbox and on Railway installs none of them.

_Alternative:_ delete the packages after install in the build scripts. Rejected as the main route: it saves the disk in the image but still downloads 300 MB or more on every build. It stays as the fallback if a later Bun changes how `overrides` treats optional dependencies.

_Alternative:_ `bun install --omit=optional`. Rejected: it also drops `node-pty`, `playwright` and the native bindings of the build tools.

### 9. Server and sandbox runners install the pinned version at build time

One script, `scripts/install-claude-code.sh <prefix>`, installs `@anthropic-ai/claude-code@<pinned>` into `<prefix>` with Bun and runs `<prefix>/node_modules/.bin/claude --version`, failing unless it prints the pinned version.

- **Railway:** `build-runner-deploy.sh` calls it with `packages/runtime/dist/tools/claude-code` after the runtime bundle is built; a failure fails the build (unlike `weave-driver`, which is optional). `start-railway-runner.sh` exports `CLAUDE_BINARY_PATH` to that install when the variable is not already set, so the status shows source `env` and the pinned version.
- **Sandbox:** `runner-install-script.ts` calls it after `bun install`, bounded by a timeout like its GitHub CLI step, and sets `CLAUDE_BINARY_PATH` in the runner's systemd unit (an `Environment=` line written only when the install succeeded). The sandbox env file is written later by the server, per sandbox, and holds only the server URL and the provisioning token. A failed install is logged and not fatal: the sandbox can still run other providers, and a Claude thread then shows the missing-executable error. The install is part of what a sandbox template captures, so it is paid once per commit.

The install goes in the build output, not the data volume: a volume outlives deploys, and the version must follow the deployed commit.

### 10. Telemetry

The resolver's first result per process and every change of it log one line (`namespace: 'claude-executable'`: path, version, source). Refused starts count in `agent.start.refused` with a `reason` attribute (`claude-code-missing`, `claude-code-too-old-for-model`, `claude-code-too-old-for-read-only`), so a fleet-wide problem after an SDK bump shows in Abbacchio.

## Risks / Trade-offs

- **[A local runner runs Claude Code versions funny never tested]** → The SDK and the executable speak an internal protocol; a much newer or older executable can fail mid-turn. Mitigations: the minimum covers the old side for read-only threads; `CLAUDE_BINARY_PATH` or funny's own install lets a user pin a known version; server and sandbox runners are pinned. No upper bound is added now, matching t3code. If a newer Claude Code breaks the protocol, the fix is an SDK bump, and the fallback is a `maxExclusive` beside `minimum`.
- **[The issue factory on a local runner depends on the user's Claude Code]** → A factory whose enabler runs a local runner uses that runner's executable, read-only roles included. They refuse below the minimum; above it they run on an untested version. Enablers who want a fixed version set `CLAUDE_BINARY_PATH`.
- **[Development needs Claude Code installed]** → A contributor without it cannot start a Claude thread in a dev instance. INSTALL.md already lists Claude Code as a prerequisite; the provider screen installs funny's own copy.
- **[The sandbox install adds time to the first provision of a commit]** → Bounded by the timeout and captured in the template. It replaces a download of the same size that `bun install` did before, so the net change is small.
- **[`overrides` on optional dependencies is not a documented Bun contract]** → A test asserts no SDK platform executable is on disk after install; if it fails after a Bun upgrade, the post-install deletion fallback applies.
- **[The Railway data volume holds an old `provider-tools` Claude Code]** → Irrelevant once `CLAUDE_BINARY_PATH` is set by the start script; an explicit path wins.

## Migration Plan

1. Land the resolver, the status and the version rules with the SDK packages still installed: behavior on a host with Claude Code changes from the SDK's copy to the host's. Server and sandbox runners get the pinned install in the same change, at the version they ran before.
2. Deploy the runner to Railway and check its provider status shows the pinned version from `env`.
3. Land the `overrides` and the `devDependencies` move. Publish.

Rollback: revert step 3 to bring the packages back; revert step 1 to return to the SDK's copy. `CLAUDE_BINARY_PATH` pointing at any working executable is the operator's immediate workaround in both directions.

## Open Questions

- Which models get a `minClaudeCode` at first. It needs the Claude Code changelog and changes no code path.
- Resolved: the install action installs `@latest`, so running it again updates funny's own copy, and the provider screen offers it for an installed executable that is below the minimum or has no readable version, except under an explicit `CLAUDE_BINARY_PATH` (`updateOffered`).

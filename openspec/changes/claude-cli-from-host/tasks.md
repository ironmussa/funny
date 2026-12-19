# Tasks

## 1. Version constants and parsing

- [x] 1.1 Add `packages/shared/src/claude-code-version.json` (`pinned`, `minimum`, both `2.1.322`) and a browser-safe module exporting `CLAUDE_CODE_PINNED_VERSION`, `CLAUDE_CODE_MIN_VERSION`, `parseClaudeCodeVersion(output)` and `compareClaudeCodeVersions(a, b)`; verify with unit tests for `"2.1.322 (Claude Code)"`, a bare version, garbage (null) and ordering, plus a test that `pinned >= minimum`
- [x] 1.2 Confirm `@anthropic-ai/claude-code@2.1.322` exists on the registry and its executable prints `2.1.322`; if the published versions differ from the SDK's, set both constants to the nearest published version and record it in design.md decision 4

## 2. One resolver

- [x] 2.1 Replace `packages/core/src/agents/resolve-sdk-cli.ts` with `claude-executable.ts`: `resolveClaudeExecutable(inputs?)` returning `Result<{ path, version, source }, { kind: 'missing', triedPath? }>`, candidates in the order of design.md decision 1, real path returned, funny's `provider-tools` directory skipped while scanning `PATH`; verify with tests built on temp directories for each spec scenario of "A runner uses one Claude Code executable" (user's install, only funny's, explicit path wins, explicit path missing)
- [x] 2.2 Add the version probe (`--version`, 10-second limit) cached by real path, mtime and size, with a reset function; verify with tests that a replaced file is probed again and an unchanged one is not, and that a failing probe yields `version: null`
- [x] 2.3 Apply the minimum to the choice (design.md decision 2); verify with tests for "The user's install is too old and funny's is not", "No install meets the minimum" and an explicit old path that is still used
- [x] 2.4 Move every caller to the resolver and delete `packages/runtime/src/utils/claude-binary.ts`: `sdk-claude.ts`, `utility-model.ts`, `provider-detection.ts`, `provider-setup.ts`, `mcp-service.ts`, `system-routes.ts`; verify `rg "claude-binary|resolveSDKCli" packages` finds nothing outside the new module and its tests, and `bun run typecheck` passes
- [x] 2.5 Log the resolver's first result and each change (`namespace: 'claude-executable'`: path, version, source); verify with a runtime test that two resolutions of the same file log once

## 3. Start rules

- [x] 3.1 Fail a Claude start with a typed error when the resolver finds nothing, shown in the thread, matched in `routes/threads.ts` by error kind instead of message text; verify with a test that the start emits the thread-visible error and never spawns, and that no other provider is tried
- [x] 3.2 Add optional `minClaudeCode` to `ModelDefinition` in `@funny/shared/models` and refuse, before `query()`, a start whose model needs a newer version (`claude-code-too-old-for-model`, with model, needed and found versions); a `null` version runs every model; verify with tests for both cases and for a model with no minimum
- [x] 3.3 Refuse a read-only Claude start when the version is `null` or below `CLAUDE_CODE_MIN_VERSION` (`claude-code-too-old-for-read-only`), beside the existing read-only provider refusal; verify with tests that the read-only start fails and an ordinary start on the same executable runs
- [x] 3.4 Count refused starts in a metric with a `reason` attribute for the three kinds; verify with a test on the telemetry helper's calls
- [x] 3.5 Fill `minClaudeCode` for the Claude models whose minimum the Claude Code changelog states, and leave the rest without one; verify each value against its changelog entry and list the sources in the pull request

## 4. Provider status and screen

- [x] 4.1 Report Claude's availability from the resolver, not from the SDK import; drop the `bundled` state for Claude in `providerSetupStatus`; add `source`, `warning` and the models dropped for the version (`{ model, needs }`) to the setup status; verify with `provider-detection` and `provider-setup` tests for ready, missing and old
- [x] 4.2 Drop Claude models above the resolved version from the models a runner offers (`/api/setup/status` and the runner providers query); verify with a test that an old version hides the model and a `null` version does not
- [x] 4.3 Show path, version, source, the old-version warning and the dropped models with the version each needs in the provider screen of `packages/client`, using the existing status components and `data-testid` attributes; verify with a component test for the three states and by opening the screen in a dev instance
- [x] 4.4 Check that the provider screen's install action works when Claude Code is missing and when funny's own copy is below the minimum (it must end on a version at or above it), and that the status turns available without a runner restart; fix what does not, and verify with a `provider-setup` test plus one manual run in a dev instance with `PATH` stripped of `claude`
- [x] 4.5 Update `INSTALL.md` and the provider section of `CLAUDE.md` to say a runner uses the host's Claude Code, the order it is found in, and what the screen shows; verify the documented `CLAUDE_BINARY_PATH` example still resolves

## 5. Server and sandbox runners

- [x] 5.1 Add `scripts/install-claude-code.sh <prefix>`: install `@anthropic-ai/claude-code@<pinned>` into the prefix with Bun and fail unless `<prefix>/node_modules/.bin/claude --version` prints the pinned version; verify by running it against a temp directory
- [ ] 5.2 Call it from `scripts/build-runner-deploy.sh` into `packages/runtime/dist/tools/claude-code` (a failure fails the build) and export `CLAUDE_BINARY_PATH` in `scripts/start-railway-runner.sh` when unset; verify by running the build script locally and starting the built runner in a dev instance whose status shows the pinned version from `env`
- [x] 5.3 Call it from `packages/sandbox/src/runner-install-script.ts` after `bun install`, bounded by a timeout, not fatal, setting `CLAUDE_BINARY_PATH` in the runner's systemd unit; verify with the install-script tests (the step is present, bounded, and the env line is written) and with the fake provider's contract suite
- [x] 5.4 Update `docs/guides/railway-deploy.md`: the runner runs the pinned Claude Code, and a new model that needs a newer one means bumping `pinned` (and `minimum` when the read-only options change) before the runner deploy; verify the guide's deploy steps match the scripts

## 6. Removing the SDK's platform packages

- [x] 6.1 Add `scripts/stubs/empty-package/package.json` and map the eight `@anthropic-ai/claude-agent-sdk-<platform>` packages to it in the root `overrides`; run `bun install` and verify no `claude` or `claude.exe` from those packages is on disk and the lockfile records the stub
- [x] 6.2 Add a check (`fitness:sdk-claude-binary`, in `bun run lint`) that fails when a file named `claude` or `claude.exe` exists under an `@anthropic-ai/claude-agent-sdk-*` package in `node_modules`; verify it fails with the override removed and passes with it
- [x] 6.3 Move `@anthropic-ai/claude-agent-sdk` from `dependencies` to `devDependencies` in the root `package.json`, and check in `fitness:sdk-claude-binary` that no bundle build lists the SDK as external and that a built `packages/runtime/dist/index.js` has no bare import of it; verify with `bun run build` and by packing the package (`bun pm pack --dry-run`) to confirm its manifest no longer depends on the SDK
- [x] 6.4 Find tests, scripts and e2e fixtures that expect the SDK's own executable (`rg "claude-agent-sdk-(linux|darwin|win32)"`) and move them to the resolver or to a fake executable; verify the affected suites pass on a machine state with only a fake `claude` on `PATH`

## 7. Integration checks

- [ ] 7.1 In a dev instance on a host with Claude Code: start a Claude thread, a helper generation (commit message) and an MCP listing, and confirm from the `claude-executable` log line that all three ran the same path and version
- [x] 7.2 In a dev instance with no Claude Code reachable: confirm the provider screen shows it missing with the install action, a thread start shows the error, and after the install a thread runs without restarting the runner
- [ ] 7.3 Start a read-only thread (a factory review on the test repository) on the pinned version and confirm it runs in its sandbox as before; then point `CLAUDE_BINARY_PATH` at an older executable and confirm it refuses with both versions in the message
- [ ] 7.4 Deploy the runner to Railway, confirm the provider status shows the pinned version from `env`, run one thread, and compare the image size with the previous deploy
- [ ] 7.5 Provision one sandbox thread on the new commit and confirm a Claude agent runs on the pinned version
- [ ] 7.6 Run `bun run lint`, `bun run typecheck` and the affected test suites; all pass

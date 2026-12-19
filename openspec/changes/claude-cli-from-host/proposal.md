# Proposal

## Why

funny downloads a copy of Claude Code that the user already has. `@anthropic-ai/claude-agent-sdk` is a 4 MB JavaScript controller that spawns a native `claude` executable, shipped as one optional package per platform (326 MB for linux-x64 glibc, 313 MB for musl; Bun installs both on Linux). On a developer machine that also runs Claude Code there are then four copies: the two SDK packages, funny's own install under `~/.funny/provider-tools` (used for login, provider detection and `claude mcp`), and the user's own. The agent runs on the SDK's copy (2.1.322) while login and MCP management run on another (2.1.332), so one runner uses two versions of Claude Code at once.

The SDK accepts any executable through `pathToClaudeCodeExecutable`, and funny already passes it on every start. The bundled copy is a default, not a requirement. t3code removes the SDK's platform packages at install time and always uses the user's executable.

## What Changes

- **One resolver for the Claude Code executable.** `resolve-sdk-cli.ts` (the agent) and `claude-binary.ts` (login, detection, MCP) become one resolver that returns the path, the version and where it came from. Every caller uses it, so one runner runs one Claude Code.
- **The executable comes from the host.** Order: `CLAUDE_BINARY_PATH`, the `claude` placed beside a standalone executable, the user's own install (`PATH`, common locations), funny's install under `<data dir>/provider-tools`. The SDK's platform packages are no longer a source.
- **BREAKING: the SDK's platform packages are no longer installed.** The published package stops depending on `@anthropic-ai/claude-agent-sdk` (its JavaScript is already inlined in `packages/runtime/dist/index.js`), so `bunx funny` no longer downloads them. Workspace installs (development, Railway, sandboxes) stop keeping them. A host with no Claude Code cannot start a Claude agent until one is installed; the provider screen already offers that install.
- **Server and sandbox runners install a pinned Claude Code.** The Railway runner build and the sandbox runner install script install the version named by one constant in the repository and point the runner at it with `CLAUDE_BINARY_PATH`. A deploy still fixes the version of Claude Code it runs.
- **Models are offered by Claude Code version.** A model may declare the oldest Claude Code that runs it. A runner whose Claude Code is older does not offer that model and says which version it needs. A start that names such a model fails with a thread-visible error; it is never moved to another model.
- **Read-only threads need the supported minimum.** A read-only thread (the issue factory's reviewer, triage and sentinel) refuses to start on a Claude Code older than the minimum funny supports, because its isolation depends on options of the executable. Other threads start and the provider status shows a warning.
- **The provider status says what runs.** Path, version, source, and one of: ready, missing, too old for read-only threads. A missing executable is an error with the install action, not a hidden fallback.

Out of scope: Codex's bundled binary (`@openai/codex`, 132 MB), which has the same shape and its own resolver; and trimming development dependencies from the Railway image.

## Capabilities

### New Capabilities

- `claude-code-executable`: which Claude Code executable a runner uses for agents, login and MCP management; how its version is read and what that version allows (models, read-only threads); what a runner does when none is found; and how server and sandbox runners get a pinned one.

### Modified Capabilities

None. `agent-sdk-compatibility` keeps its requirement (sessions still run through the same adapter contract); `desktop-app` requirements do not name the executable.

## Impact

- **Code:** `packages/core/src/agents/resolve-sdk-cli.ts`, `packages/core/src/agents/sdk-claude.ts`, `packages/runtime/src/utils/claude-binary.ts`, `packages/runtime/src/utils/provider-detection.ts`, `packages/runtime/src/services/provider-setup.ts`, `packages/runtime/src/services/mcp-service.ts`, `packages/runtime/src/services/utility-model.ts`, `packages/runtime/src/app/system-routes.ts`, the read-only start in `packages/runtime/src/services/agent-startup/`, `packages/shared/src/models.ts` (per-model minimum), the provider status UI in `packages/client`.
- **Build and deploy:** root `package.json` (`dependencies`), `scripts/build-runner-deploy.sh`, `scripts/start-railway-runner.sh`, `packages/sandbox/src/runner-install-script.ts`, the install-time removal of the SDK's platform packages.
- **Docs:** `INSTALL.md` (Claude Code is a requirement of a local runner, as it already says), `docs/guides/railway-deploy.md` (the rule "a new model needs a runner deploy for the bundled CLI" becomes "bump the pinned Claude Code version"), `CLAUDE.md`.
- **Size:** about 640 MB less per Linux install (326 MB where only one variant was installed). Server runners trade the SDK's copy for one pinned install of the same size.
- **Risk:** funny runs on Claude Code versions it was not tested with on local runners. See design.md.

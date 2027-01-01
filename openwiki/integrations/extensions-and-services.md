# Providers, plugins, MCP, and the standalone services

funny's "integration surface" splits into three groups: (1) agent providers wired directly into the live app, (2) plugin/extension contracts the client and browser consume, and (3) standalone services that run as separate processes and talk to funny only over HTTP. Confusing (2)/(3) with "part of the runtime" is the most common onboarding mistake in this repo — most of them have **no in-repo consumers**.

## 1. Agent providers (wired into the live app)

Multi-provider support lives in `packages/core/src/agents/`, selected per thread via `process-factory.ts`:

- `sdk-claude.ts` — Claude via `@anthropic-ai/claude-agent-sdk`.
- `codex-process.ts` — Codex over `codex app-server` (`codex-app-server.ts`, items mapped in `codex-items.ts`), the CLI's two-way JSON-RPC surface: Codex can ask the user a question (shown as the `AskUserQuestion` card) and ask for approvals (structured permission cards answered on the live connection). `@openai/codex-sdk` stays installed only to locate the vendored binary (`codex-binary.ts`).
- `packages/shared/src/provider-descriptors.ts` — The registry: one descriptor per provider (label, model catalog kind, limits, install and sign-in, capabilities). Every list of providers derives from it. To add a provider: its descriptor (over a manifest when it speaks ACP), its catalog in `MODEL_REGISTRY`, its process class in `process-factory.ts` and its translations; the first three do not compile while one is missing.
- `cursor-acp.ts`, `opencode-acp.ts`, `generic-acp.ts` — Agent Client Protocol (ACP) stdio adapters for Cursor, opencode, and other installed ACP-compatible CLIs. `generic-acp.ts` resolves spawn commands from the pluggable provider-manifest system in `packages/shared/src/provider-manifest*.ts`. When an ACP agent asks for a permission (`session/request_permission`) that no saved rule answers, it shows a structured permission card and the decision goes back on the live connection (`acp-permissions.ts`), so the turn continues without restarting the agent; a stop, a steer or a follow-up answers the request `cancelled`.
- `grok-acp.ts` — xAI's Grok Build CLI (`grok agent stdio`), signed in with `grok login --device-auth` on the runner or with the user's saved xAI key (`XAI_API_KEY`; Grok prefers its own login when it has both). It opens a session only after ACP `authenticate` (`acp-authenticate.ts`, manifest `auth.authenticate`), and `sessionMeta` turns off an always-approve set in the user's own Grok configuration. Left alone, Grok runs the commands it holds to be safe, and what the repository's allow rules name, without asking; in `ask` and `confirmEdit` funny loads a small plugin for that one process (`grok-ask-plugin.ts`) whose hook sends every command, edit and MCP call to the permission card. If the plugin cannot be written, the agent does not start. Grok's questions and plans are requests of its own (`grok-interaction.ts`), shown on the question and plan cards; the user's next message answers them.
- `llm/llm-api-process.ts` — generic LLM-API providers.

**MCP (Model Context Protocol) support** for funny's own agents is implemented server-side: `packages/runtime/src/services/mcp-service.ts`, `mcp-oauth.ts`, `services/agent-startup/load-mcp-servers.ts`, exposed via `packages/runtime/src/routes/mcp.ts`, with client-side configuration UI at `packages/client/src/components/McpServerSettings.tsx`. This is unrelated to `packages/memory`'s own separate MCP server (see below) — same protocol, two independent implementations.

### Codex transport and permission approvals

Codex uses only the official SDK transport. The retired `FUNNY_CODEX_TRANSPORT` setting has no effect. The SDK integration can report a blocked operation but cannot receive an interactive response, so Funny shows a recovery state with guidance to start a new run with a suitable permission mode.

Structured permission cards (Codex and the gated ACP providers) keep the `codex-acp` wire tag, readable for persisted history and older remote runners; this version cannot launch the Codex ACP adapter.

### Provider accounts (Settings > Providers)

Claude, Codex and Grok are signed in and out from funny, without a terminal (openspec `provider-account-login`). The runner does it (`services/provider-account/`, routes `/api/system/providers/:provider/account`), on the project's runner when started from a project, else the user's default one.

| Provider | Sign-in                                                                          | Account state             |
| -------- | -------------------------------------------------------------------------------- | ------------------------- |
| Claude   | `claude auth login`: funny shows the link and takes the code the page gives back | `claude auth status`      |
| Codex    | app server `account/login/start` with a device code                              | app server `account/read` |
| Grok     | `grok login --device-auth`: link and code are read from its output               | ACP handshake             |

An attempt lives in the runner's memory, expires after 15 minutes, and its link and codes are never stored or logged. A Claude execution profile has its own account; the runner takes its directory from the stored profile. Turning a provider off hides it from the model picker: Claude and Codex threads go on running, and a thread of a disabled ACP provider is refused, never run on Claude.

## 2. Visualizer plugins and the browser annotator

- **`packages/plugin-sdk`** is the stable, versioned public contract (`peerDependencies: react >=19`) third-party visualizer plugin authors compile against. The client's own built-in visualizers (Mermaid, CSV — see `packages/client/src/visualizers/builtin.tsx`, `host-api.ts`, `host-runtime.ts`) use the exact same `VisualizerPlugin` contract, loaded at runtime via import-map shims served from `packages/client/public/vendor/funny-plugin-sdk.mjs` / `funny-host.mjs` (see [`docs/visualizer-plugins.md`](../../docs/visualizer-plugins.md)). Third-party plugins are managed with `funny ext install/list/remove` against `~/.funny/extensions/`; the example plugin repo lives at `github.com/ironmussa/funny-extensions` (a separate repo, not in this monorepo).
- **`packages/chrome-extension`** ("Funny — UI Annotator") is a Chrome MV3 extension letting users select/annotate DOM elements on any page and send them to funny for AI analysis. It is a **sibling implementation** of the in-app "Browser Annotator Panel" feature (driven by Playwright/CDP screencasting: `packages/runtime/src/services/browser-session-manager.ts`, `packages/client/src/components/browser-panel/`) — the two share only a small DOM-extraction helper module, `packages/shared/src/dom/extract.ts`. Building/loading the extension is a separate step from running funny itself.

## 3. Standalone services (separate processes, HTTP-only coupling)

None of the packages below are imported by `client`, `server`, or `runtime`. They run as independent processes and, where they integrate at all, do so over HTTP against funny's ingest API or against each other.

| Package                                             | What it does                                                                                                                                                           | How it talks to the rest of the system                                                                       |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `packages/reviewbot` (`@funny/reviewbot`)           | Fetches a GitHub PR diff, sends it to the Anthropic API, posts a structured review via `gh pr review`. Runs its own Hono server receiving GitHub webhooks directly.    | Reports results into funny's ingest API via `@funny/ingest-client`                                           |
| `packages/memory` (`@funny/memory`, "Paisley Park") | Standalone project-memory system: semantic search, temporal decay, LLM-powered consolidation over a libSQL store. Own REST API (:4020) and its own MCP server (stdio). | No integration found anywhere in the app — treat as an independent tool today                                |
| `packages/harness` (`@funny/harness`)               | Experimental public SDK for authoring agents/sessions/tools/workflows without importing the full server/runtime app; wraps `@funny/pipelines` + `@funny/core`.         | No consumers yet; its own README notes the package name may change before an npm publish                     |
| `packages/design-client` (`@funny/design-client`)   | "Open Design" — a planned open-source clone of Claude Design for AI-driven visual prototyping (HTML+Tailwind output).                                                  | Static status page builds with Vite; generation/editor functionality remains planned (`docs/open-design.md`) |
| `packages/ingest-client` (`@funny/ingest-client`)   | Thin client (`FunnyClient`) that `reviewbot` uses to call funny's ingest webhook API.                                                                                  | The glue, not a feature on its own                                                                           |

If you're new to the repo and see one of these packages referenced in an issue or PR, check this table before assuming it's part of the running client/server/runtime app — most of them are separately deployed tools that happen to live in the same monorepo.

Memory consolidation uses an external OpenAI-compatible Chat Completions API. When CLI-backed access is needed, run [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) separately; Funny does not bundle or launch a proxy. Configure a versioned base URL (for example `http://localhost:8317/v1`), client API key, and a model advertised by the server. See [memory configuration](../../packages/memory/README.md#how-it-connects-to-the-llm).

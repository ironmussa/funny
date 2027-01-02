# Client platform boundary

`@funny/client-core` contains renderer-independent client behavior. It compiles with only the
ES2023 library and must not import React renderers, browser/Electron/Vite packages, DOM types, or
browser globals. `@funny/client` remains the React DOM application (served in browsers and in the
Electron desktop shell) and owns the concrete platform adapter.

## Composition flow

```text
browser / Electron environment
        │
        ▼
createWebPlatform ── validates ── ClientPlatform
        │                              │
        │                              ├─ storage
        │                              ├─ navigation
        │                              ├─ transport
        │                              ├─ lifecycle
        │                              ├─ semantic effects
        │                              ├─ desktop (optional Electron preload capability)
        │                              └─ diagnostics
        ▼
compatibility hooks/stores, API clients, realtime controllers, then React
```

Factories receive only the capabilities they use. They do not import the application composition
singleton. Compatibility modules in `@funny/client` bind vanilla stores to React and retain legacy
exports while callers migrate incrementally.

## Server-backed entity state: the data layer

Server-backed entities no longer live in Zustand stores. They live in `packages/client/src/data/`
(openspec change `adopt-tanstack-db-client`), which is renderer-independent: only the `hooks.ts`
file of each entity folder imports React, and the folder never imports `@/stores`,
`@/components` or `sonner`.

- **One `DataLayer` per session** (`data/runtime.ts`, `data/data-layer.ts`). It owns every
  collection, a shared query-core `QueryClient` and an abort signal, and is replaced when the
  user or active organization changes. Entity modules attach their resources lazily.
- **Collections** (TanStack DB) for rows with per-row writes: threads, projects, agent
  templates, git status, automations and runs, comments, jobs, watchers,
  pipeline approvals.
- **Queries** for request-shaped data: runner providers, sandbox connections, ACP models,
  template usage stats, project branch listings (`data/projects/branches.ts`), PR detail and
  review threads (`data/pull-requests/`). `staleTime` and in-flight de-duplication replace the
  former per-store cooldown and `loading` maps.
- **Writes**: user actions are optimistic transactions in `data/*/actions.ts`
  (`data/optimistic-write.ts` rolls back with a toast). Server responses and realtime events
  are synced writes through loaders and `apply*Event` functions. Thread writes are fenced per
  field (`data/threads/merge.ts`) so a response that started before a confirmed write cannot
  revert it.
- **Reads**: components use `data/*/hooks.ts` live queries; non-React code uses `data/*/read.ts`.
- **Resync**: `data/resync.ts` invalidates every query on reconnect and refetches those with a
  mounted reader.
- **Guardrail**: `scripts/fitness/check-client-data-layer.ts` (in `bun run lint`) rejects
  collection writes outside `src/data/**` (except the `stores/thread-row-writes.ts` shim) and
  the removed Zustand thread index (`threadsById`, bucket arrays) or its helpers.

The remaining stores hold UI state and the loaded thread payload (`threadDataById`: messages,
tool calls, events), which `stores/thread-mutations.ts` patches together with its
`activeThread` mirror.

## Store inventory

Classification is behavioral. “Portable” means the file is renderer-neutral or is a thin binding
over a core factory. “Mixed” means useful state is coupled transitively to the web API, app effects,
or another renderer store. “Web” means the state exists specifically to drive the DOM renderer.

| Classification    | Production files                                                                                                                                                                                                                                                                                                                                                   | Ownership note                                                                                                                                                                                                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Portable          | `circuit-breaker-store.ts`, `thread-mutations.ts`, `thread-read-store.ts`, `thread-row-writes.ts`, `thread-select-helpers.ts`, `thread-selectors.ts`, `thread-state.ts`, `thread-store-internals.ts`, `thread-types.ts`, `thread-view.ts`                                                                                                                          | Core factories or pure state/types. The two compatibility stores are React bindings over `client-core`.                                                                                                                                                                                                                   |
| Mixed             | `app-store.ts`, `auth-store.ts`, `commit-progress-store.ts`, `native-git-store.ts`, `pipeline-store.ts`, `presence-store.ts`, `profile-store.ts`, `project-store.ts`, `runner-status-store.ts`, `settings-store.ts`, `store-bridge.ts`, `thread-history-store.ts`, `thread-machine-bridge.ts`, `thread-store.ts`, `thread-ws-handlers.ts`, `workflow-run-store.ts` | State or transformations may be reusable, but the module still imports web API singletons, browser persistence/effects, React transitions, or other mixed stores. `settings-store` delegates portable preferences to core and retains server/CSS concerns. `project-store` receives route snapshots through the platform. |
| Intentionally web | `branch-picker-store.ts`, `browser-panel-store.ts`, `draft-store.ts`, `internal-editor-store.ts`, `media-preview-store.ts`, `preview-store.ts`, `review-pane-store.ts`, `terminal-store.ts`, `test-store.ts`, `thread-context.tsx`, `ui-store.ts`                                                                                                                  | Renderer interaction, panels, DOM/editor/terminal state, React context, or browser-only local UI persistence.                                                                                                                                                                                                             |

When moving a mixed module, extract its stable state transitions or a narrow action port. Do not move
an entire Zustand store merely because some fields are reusable.

## Intentionally renderer-specific areas

These stay in `@funny/client` and a future renderer supplies native equivalents instead of DOM
shims:

- layout measurement and browser observers;
- selection, scroll, drag-and-drop, shortcuts, clipboard, and focus behavior;
- CSS variable/theme application (portable preference values live in core);
- Monaco and terminal rendering;
- browser panels, preview windows, and DOM custom-event delivery;
- React hooks, contexts, components, and router bindings.

### Fonts (openspec `font-choices`)

Settings > Appearance has four font slots: interface, reading (chat messages and markdown; follows
the interface font while `inherit`), code, and terminal (follows the code font while `inherit`),
plus a code ligatures switch. The split follows the boundary above:

- **Core (`client-core/src/stores/preferences.ts`):** a choice is a string, stored per device —
  `theme`, `system`, `inherit`, a catalog id, or `family:<name>` for a font installed on this
  computer. `parseFontChoice` / `sanitizeFontFamilyName` keep a stored or typed name from ending
  or extending the CSS value. It knows no catalog: an unknown id falls back in the renderer.
- **Catalog (`lib/font-catalog.ts`):** the bundled fonts. The theme fonts (Geist, Noto and
  their monospace pairs) are imported in `main.tsx` because themes name them in `globals.css`; every other entry has
  a `load()` that fetches its own chunk only when a slot uses it.
- **Resolution (`lib/font-families.ts`):** one place turns the four choices into the CSS variables
  (`--font-sans`, `--font-mono`, `--font-reading`). A named family is always followed
  by the theme's font, so a font missing on this computer falls back by itself.
- **Theme fonts (`globals.css`):** a theme names two, `--theme-font-sans` and `--theme-font-mono`;
  all code uses the second one, file names included. What cannot read CSS (Monaco, xterm, the text
  measurements) takes the font in use from the variables with `useActiveFont` / `activeFontStack`
  (`platform/web/active-fonts.ts`): do not name a font in code outside the catalog.
- **Web effects:** `settings-store` loads the fonts in use (`loadWebFonts`) before it writes the
  variables (`platform/web/font-family-effects.ts`), keeping only the latest change. Monaco calls
  `remeasureFonts()` on every `document.fonts` `loadingdone` (`lib/monaco-setup.ts`); terminals use
  `useTerminalFontFamily` (`components/terminal/xterm-utils.ts`), which measures the cell again when
  one of their families finishes loading. Terminals never use ligatures.
- **Installed fonts (`platform/web/installed-fonts.ts`):** Chromium and Electron use
  `queryLocalFonts()` (Electron's main process auto-approves the `local-fonts` permission for the
  funny UI origin; regular browsers prompt once or read silently if already granted); elsewhere the
  picker takes a typed name. `lib/font-detection.ts` measures on a canvas whether a family is
  installed and whether it is monospace (code and terminal refuse a proportional font).

## Adding portable behavior

Move logic to `client-core` only when it has a concrete non-renderer use and can be expressed through
an existing narrow capability or action port. Add a capability only when injection is necessary,
provide an in-memory implementation, add a no-DOM test, and retain web parity coverage. Run
`bun run fitness:layering:test` and `bun run fitness:layering` to verify the boundary.

## Permanent client telemetry

`packages/client/CLAUDE.md` lists the metrics and spans that must stay in the code. This is how to read each one: its attributes, when it is emitted, and what a sample (or its absence) means.

- **`service.version`** on every record of client, server and runner: the short commit, plus `-dirty` with uncommitted changes (`@funny/shared/lib/telemetry-identity`). Compare two builds with Abbacchio's `/api/compare?baselineVersion=…&candidateVersion=…`. A dev page keeps the commit it was loaded with, even after a hot update: reload it to measure new code. Metrics are kept only a few days, so compare soon after landing.
- **`ws.connected`** (counter, attr `transport`) — `hooks/use-ws.ts`, every Socket.IO connect. `transport=polling` is the smoking gun of a reverse proxy failing the WS upgrade (dropped trailing events).
- **`ws.transport_upgrade`** (counter, attr `transport`) — polling upgraded to websocket. Missing samples = the upgrade never happened.
- **`ws.protocol_incompatible`** (counter) — `lib/realtime/protocol-mismatch.ts`, when the server rejects `browser.v1` negotiation as incompatible (the tab's generated schema is older than the server's). Browser sessions travel only over `browser.v1`, so a sample explains a browser panel stuck on "Spawning Chrome…" until the user reloads.
- **`ws.connect_refused`** (counter, attr `reason` = shutting-down|origin) — `lib/realtime/connect-refusal.ts`: the server is closing (the client asks again by itself, 2 s to 10 s apart) or the page's origin is not allowed (one notice, nothing retries). `shutting-down` samples with no `ws.connected` after them mean the retry never got through.
- **`ws.result_received`** (counter, attr `status`) — `hooks/ws-event-dispatch.ts`, every `agent:result`. Tells "event never arrived" from "event arrived but the store didn't apply".
- **`ws.dispatch_result`** (span, attr `status`) — wraps the result→store-applied path. Surfaces React 19 transition lag.
- **`review.refresh_outcome`** (counter; attrs `outcome` = applied|superseded|aborted|error, `files`, `threadId`, and on `applied` `source` = fetched|reused) — `hooks/use-diff-data.ts`, every Changes-tab diff-summary refresh that asks for one (none for a thread whose git status says its worktree is missing). `reused`: a switch back to a context within 15 s whose checkout did not change reuses its summary (`recentDiffSummary` in `data/git/diffs.ts`). Separates the two ways the review pane wrongly shows "No changes" on a dirty tree: the fetch returned 0 files (`outcome=applied files=0`), or it succeeded and the epoch/abort guard discarded it (`aborted|superseded`).
- **`review.reset_gate`** (counter; attrs `decision` = refresh|defer|skip-branch-hydration, `contextChanged`, `threadId`) — `hooks/use-review-state.ts`, the context-change reset effect, the primary refresh trigger on thread/project switch. For a stale "No changes" after a switch: no sample ⇒ the effect never ran (`gitContextKey` didn't change: the right pane follows a different thread id, e.g. `liveColumnsOpen` grid selection); `decision=defer` ⇒ the right pane was closed (`openPanels.right` unset; the hook still calls the flag `reviewPaneOpen`), so the refresh was skipped.
- **`thread.open_fits_in_view`** (counter, attr `fits`) — `components/thread/use-report-open-fit.ts`, once per thread open, when the stream measures whether the whole loaded thread fits in its viewport. `fits=true` opens offer no recap (openspec `thread-recap`). If recaps show on one-screen threads, a missing sample means the measurement never ran and the recap fell back after `RECAP_FIT_WAIT_MS`.
- **`thread.scroll_restore`** (counter, attr `outcome` = bottom|anchor|progress) — `components/thread/use-frozen-scroll.ts`, once per thread switch when the saved scroll position is applied. For "thread reopens at the wrong scroll position": a stream of `progress` for a thread the user always leaves at the bottom means the saved position is being corrupted (a save that fires after a switch must not record the next thread's position). A view restored to `bottom` may then go to the "New" line, when something was written while the thread was not on screen (`stores/thread-seen-store.ts`).
- **`ui.long_frame`** (gauge, value = frame duration in ms; attrs `dominant` = script|style-layout|other, `view`, `script_ms`, `style_layout_ms`, `forced_layout_ms`, `blocking_ms`, the longest script's `invoker`, `fn`, `src`, and the script that forced the most layout as `forced_invoker`, `forced_fn`, `forced_src`) — `lib/long-frame-telemetry.ts`, every animation frame of 100 ms or more that blocked the main thread (Chromium `long-animation-frame` with `blockingDuration` above 0, at most 30 per 10 s; a frame that only waited to be presented, as in a covered window, is not reported). For "the UI is slow / scroll is jerky": `dominant=style-layout` points at the size of the DOM or a style change over a large subtree, `dominant=script` at the handler in `invoker` / `fn` / `src`. No samples during a jerk means the main thread was free and the time went to raster or the GPU.
- **`ui.react_commit`** (gauge, value = the commit's `actualDuration` in ms; attrs `surface`, `phase` = mount|update|nested-update, `view`, `base_ms`, `visible`, `cause`) — `components/RenderProfiler.tsx` (`lib/react-commit-telemetry.ts`), every React commit of 50 ms or more in a wrapped surface (`sidebar`, `project-header`, `conversation`, `prompt` (inside `conversation`), `tool-<id>`, `<view>-board`; at most 30 per 10 s). Names the component behind a `ui.long_frame` that only says `react-dom`. React calls profilers only in development and profiling builds: there are no samples from production.
  - `base_ms` is the subtree's render time without memoization: `actualDuration` far below it means memoization works; close to it means the whole surface re-rendered.
  - `visible`: whether its dock panel is the one shown (absent outside a dock panel).
  - `cause`: the inputs whose identity changed, for a surface that calls `useRenderCause` (`lib/render-cause.ts`; today `tool-history`): `mount`, their names, or `unlisted` for a state or context it does not list. Absent there means only a nested component rendered.
- **`thread.load.commit_ms` / `thread.load.paint_ms`** (gauges; attrs `path` = select|live, `priority` = urgent|transition, `messages`) — `lib/thread-load-commit-telemetry.ts`, marked at each publish of a fetched thread (`stores/thread-store-select.ts`, `stores/thread-store-live-refs.ts`) and reported by the conversation's layout effect (`hooks/use-thread-load-commit-telemetry.ts`): publish → React commit of the conversation, and publish → the frame after it. Explains `http.client.handling_ms` for `threads.get` (the time after `thread.load.apply_ms`). Works in production, unlike `ui.react_commit`: a long `commit_ms` with no long `ui.react_commit` is React waiting (a transition yielding); a long gap to `paint_ms` is layout and paint. A load during which the page was hidden is not reported.
- **`thread.load.queue_ms`** (gauge, attr `path` = live) — `stores/live-landing-queue.ts`, how long a grid column's fetched thread waited for its turn. Columns land one per painted frame, the selected one first, then those in view, never while the grid glides to a column (`components/live-columns/grid-glide.ts`, at most 700 ms) or another column mounts its conversation (`column-arrival.ts`, a deferred render of at most 200 ms). Every landing waits at least one frame, so 10-20 ms is the floor. It is not part of `thread.load.paint_ms`, which starts at the store write: add both to compare with samples from before the queue.
- **`thread.load.fetch`** (counter; attrs `source` = data-actor|live|refresh, `mode` = full|reused|updated|changed, `reason` on `full` and `changed`) — `lib/thread-snapshot-reuse.ts` (and `stores/thread-store-refresh.ts` for `refresh`), every `threads.get` that loads a thread. `reused`: a reopen served from a kept snapshot after a one-message probe. `updated`: one that read only the messages it lacked; a copy kept while the thread ran is accepted only when its tool calls and answers count the same as the server's. `changed`: a probe that found the thread changed and loaded it in full. `reason` says why a thread was downloaded in full: `not-kept`, `resync` (`refresh`), or what stopped the update (`no-mark`, `window`, `none-kept`, `too-many`, `page-failed`, `not-joined`, `tool-calls`, `seen-mark`). A high `changed` share on settled threads means the reuse check is too strict; `threads.get` bytes per hour with few `reused` samples means opens bypass `fetchThreadForOpen`.
- **`http.client.shared`** (gauge, value 1; attrs `method`, `path` = route template) — `client-core/src/api-client.ts`, each time a GET shares the answer of an identical GET started less than `SHARED_GET_WINDOW_MS` before instead of going out again. A route with many samples has two callers in the same tick to merge at the source (each still parses and applies the answer).

### Log level toggles

`__funnyLog.setLevel(level)` raises the global floor, `setNamespaceLevel(ns, level)` one namespace, `clearNamespaceLevel(ns)` makes that namespace follow the floor again, and `clear()` resets to the defaults. All four apply immediately, with no reload: they re-resolve the floor plus every namespace override, push it onto the loggers that already exist, and retune the console capture via `interceptConsole({ level })`. The keys `funny:log-level` and `funny:log-ns:<namespace>` (e.g. `funny:log-ns:ws=debug`) written by hand take effect on the next page load. `VITE_OTLP_ENDPOINT` turns export on in development too, so new instrumentation is observable while it is built. The logger is `@abbacchio/browser-transport`.

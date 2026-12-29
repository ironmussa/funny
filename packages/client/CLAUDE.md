# packages/client — CLAUDE.md

## Logging & Telemetry

**Always send logs to Abbacchio.** When adding new functionality, error handling, or debug output, use the existing client-side logger and telemetry utilities so that logs, metrics, and traces are sent to Abbacchio via OTLP.

- **Logs:** Use `createClientLogger(namespace)` from `@/lib/client-logger.ts` (`@abbacchio/browser-transport`). Create a namespaced logger per module/store.
- **Metrics/Traces:** Use `metric()` and `startSpan()` from `@/lib/telemetry.ts` for recording metrics and traces with W3C Trace Context propagation.
- Do NOT use bare `console.log` / `console.error` — always prefer the structured logger so output reaches Abbacchio.
- The `abbacchio/*` lint rules check this (`tools/oxlint/abbacchio`): a unit on every metric, no ids in its attributes, spans ended, the caught error in the log. New log messages are constant, with their values as fields.
- **Export is enabled by the endpoint, not by the environment.** `VITE_OTLP_ENDPOINT` turns client telemetry on in development too (same rule as the runtime), so the instrumentation below is observable while you build it — not only in prod. Set `VITE_OTLP_ENABLED=false` to silence a tab.
- When creating new stores, hooks, or significant UI interactions, add relevant log calls and spans (e.g., API call duration, user action traces).

### Log levels are PERMANENT — do not add/remove logs per investigation

Instrumentation is supposed to be a fixed fixture of the code, not something you sprinkle in for one debug session and rip out afterwards. The level system below exists so you can leave detail in place and toggle visibility at runtime instead.

**Level policy — choose by frequency, not by "how important is this right now":**

- `error` / `warn` — unexpected failure paths. **Always on** in prod. Never gate behind any flag.
- `info` — milestones that should be visible per session: WS connect, transport name, `agent:result` received, route changes, auth state changes. **Always on** in prod. Default ship level.
- `debug` — high-frequency / noisy traces: every WS chunk, every RAF flush, every status transition, queue dedups, render cycles. **Off in prod by default**, toggled at runtime via localStorage (see below).
- `trace` — extreme detail (per-keystroke, per-frame). Reserved; use sparingly.

**Default level**: `info` in prod (`import.meta.env.PROD === true`), `debug` in dev. This is set inside `client-logger.ts` (`resolveClientLogLevel()`) — do NOT change it. The `AbbacchioProvider` console capture in `main.tsx` reads the same resolver, so there is one level for the whole client; never hardcode a `level` prop there. If you find yourself wanting to "promote" a debug log to info so it shows up in prod, that's a sign it's a milestone — pick the right level once and leave it.

**Runtime toggles (work in prod, no redeploy):**

```js
// In DevTools console:
__funnyLog.setLevel('debug'); // raise global floor
__funnyLog.setNamespaceLevel('ws', 'debug'); // raise just one namespace
__funnyLog.clearNamespaceLevel('ws'); // that namespace follows the floor again
__funnyLog.clear(); // reset to defaults
```

All four apply **immediately**, with no reload: they re-resolve the floor plus every namespace override, push it onto the loggers that already exist, and retune the console capture via `interceptConsole({ level })`. A namespace override always wins over the global floor until it is cleared.

`client-logger.ts` owns that resolution on purpose — do NOT set a level directly on a logger returned by `createClientLogger`. `Logger.child()` delegates through the prototype, so a child that sets its own level shadows the parent permanently and would stop following the toggles. Note also that `createClientLogger` returns one shared instance per namespace.

Writing the localStorage keys by hand still works, but only takes effect on the next page load.

Or via localStorage directly:

- `funny:log-level` — global floor (`trace|debug|info|warn|error|fatal`)
- `funny:log-ns:<namespace>` — per-namespace override (e.g. `funny:log-ns:ws=debug`)

**Do not introduce new toggle keys or rename these.** Other agents / scripts / runbooks depend on them.

### Metric / log decision rule

- High-frequency event you want to see **always** (every result, every WS connect, every API call) → **metric**, NOT a log. Metrics are orders of magnitude cheaper than logs and graphable in Abbacchio.
- Causal chain across async boundaries (WS event → store applied) → **span** via `startSpan()`. Don't bracket it with two log lines.
- Discrete milestone or unexpected condition → `info` / `warn` / `error` log.

**Rule of thumb**: if the line would say "X happened with value Y", it's probably a metric (`metric('x', y, { attributes: {...} })`), not a log.

### Permanent instrumentation points — do not remove

These exist specifically to diagnose production-only issues without redeploying. If you're refactoring the surrounding code, KEEP these in place:

- Every record of the client, server and runner carries `service.version`: the short commit, plus `-dirty` with uncommitted changes (`@funny/shared/lib/telemetry-identity`). Compare two builds with Abbacchio's `/api/compare?baselineVersion=…&candidateVersion=…`. A dev page keeps the commit it was loaded with, even after a hot update: reload it to measure new code. Metrics are only kept for a few days, so compare soon after landing.
- `ws.connected` (counter, attr `transport`) — emitted on every Socket.IO connect in `hooks/use-ws.ts`. Surfaces reverse-proxy WS-upgrade failures (`transport=polling` is the smoking gun for dropped trailing events).
- `ws.transport_upgrade` (counter, attr `transport`) — emitted when polling upgrades to websocket. Missing samples = upgrade never happened.
- `ws.protocol_incompatible` (counter) — emitted in `lib/realtime/protocol-mismatch.ts` when the server rejects `browser.v1` negotiation as incompatible (the tab's generated schema is older than the server's). Browser sessions travel only over `browser.v1`, so a sample here explains a browser panel stuck on "Spawning Chrome…" until the user reloads.
- `ws.connect_refused` (counter, attr `reason` = shutting-down|origin) — emitted in `lib/realtime/connect-refusal.ts` when the server refuses the socket because it is closing (the client asks again by itself, 2 s to 10 s apart) or because the page's origin is not allowed (the user sees one notice and nothing retries). `shutting-down` samples with no `ws.connected` after them mean the retry never got through.
- `ws.result_received` (counter, attr `status`) — emitted in `hooks/ws-event-dispatch.ts` for every `agent:result`. Lets us distinguish "event never arrived" from "event arrived but store didn't apply".
- `ws.dispatch_result` (span, attr `status`) — wraps the result→store-applied path. Surfaces React 19 transition lag.
- `review.refresh_outcome` (counter, attrs `outcome` = applied|superseded|aborted|error, `files`, `threadId`, and on `applied` `source` = fetched|reused: a switch back to a context within 15 s whose checkout did not change reuses its summary, `recentDiffSummary` in `data/git/diffs.ts`) — emitted in `hooks/use-diff-data.ts` for every Changes-tab diff-summary refresh that asks for one (none for a thread whose git status says its worktree is missing). Distinguishes "the Changes tab showed no changes because the fetch returned 0 files" (`outcome=applied files=0`) from "the fetch succeeded but the result was discarded by the epoch/abort guard" (`outcome=aborted|superseded`) — the two ways the review pane can wrongly render "No changes" on a dirty tree.
- `review.reset_gate` (counter, attrs `decision` = refresh|defer|skip-branch-hydration, `contextChanged`, `threadId`) — emitted in `hooks/use-review-state.ts` in the context-change reset effect, the primary refresh trigger on thread/project switch. If a switch shows a stale "No changes": no `reset_gate` sample for that switch ⇒ the effect never ran (gitContextKey didn't change — the right pane is following a different thread id, e.g. `liveColumnsOpen` grid selection); `decision=defer` ⇒ the right pane was closed (`openPanels.right` unset; the hook still calls the flag `reviewPaneOpen`) so the refresh was skipped.

- `thread.open_fits_in_view` (counter, attr `fits`) — emitted in `components/thread/use-report-open-fit.ts` once per thread open when the stream measures whether the whole loaded thread fits in its viewport. `fits=true` opens offer no recap (openspec `thread-recap`); if recaps show on one-screen threads, a missing sample means the measurement never ran and the recap fell back after `RECAP_FIT_WAIT_MS`.

- `thread.scroll_restore` (counter, attr `outcome` = bottom|anchor|progress) — emitted in `components/thread/use-frozen-scroll.ts` once per thread switch when the saved scroll position is applied. Diagnoses "thread reopens at the wrong scroll position": a stream of `progress` outcomes for a thread the user always leaves at the bottom means the saved position is being corrupted (a save that fires after a switch must not record the next thread's position). A view restored to `bottom` may then go to the "New" line, when something was written while the thread was not on screen (`stores/thread-seen-store.ts`).

- `ui.long_frame` (gauge, value = frame duration in ms; attrs `dominant` = script|style-layout|other, `view`, `script_ms`, `style_layout_ms`, `forced_layout_ms`, `blocking_ms`, the longest script's `invoker`, `fn`, `src`, and the script that forced the most layout as `forced_invoker`, `forced_fn`, `forced_src`) — emitted in `lib/long-frame-telemetry.ts` for every animation frame of 100 ms or more that blocked the main thread (Chromium `long-animation-frame` with `blockingDuration` above 0, at most 30 per 10 s; a frame that only waited to be presented, as in a covered window, is not reported). Diagnoses "the UI is slow / scroll is jerky": `dominant=style-layout` points at the size of the DOM or a style change over a large subtree, `dominant=script` at the handler named in `invoker` / `fn` / `src`. No samples during a jerk means the main thread was free and the time went to raster or the GPU.

- `ui.react_commit` (gauge, value = the commit's `actualDuration` in ms; attrs `surface`, `phase` = mount|update|nested-update, `view`, `base_ms` = the subtree's render time without memoization, `visible` = whether its dock panel is the one shown (absent outside a dock panel), `cause` = the inputs whose identity changed, for a surface that calls `useRenderCause` (`lib/render-cause.ts`; today `tool-history`): `mount`, their names, or `unlisted` for a state or context it does not list; absent there means only a nested component rendered) — emitted by `components/RenderProfiler.tsx` (`lib/react-commit-telemetry.ts`) for every React commit of 50 ms or more in a wrapped surface (`sidebar`, `project-header`, `conversation`, `prompt` (inside `conversation`), `tool-<id>`, `<view>-board`; at most 30 per 10 s). Names the component behind a `ui.long_frame` that only says `react-dom`. React calls profilers only in development and profiling builds: there are no samples from production. `actualDuration` far below `base_ms` means memoization works; close to it means the whole surface re-rendered.

- `thread.load.commit_ms` / `thread.load.paint_ms` (gauges; attrs `path` = select|live, `priority` = urgent|transition, `messages`) — `lib/thread-load-commit-telemetry.ts`, marked at each publish of a fetched thread (`stores/thread-store-select.ts`, `stores/thread-store-live-refs.ts`) and reported by the conversation's layout effect (`hooks/use-thread-load-commit-telemetry.ts`): publish → React commit of the conversation, and publish → the frame after it. Explains `http.client.handling_ms` for `threads.get` (the time after `thread.load.apply_ms`). Works in production, unlike `ui.react_commit`: a long `commit_ms` with no long `ui.react_commit` is React waiting (a transition yielding), a long gap to `paint_ms` is layout and paint. A load during which the page was hidden is not reported.

- `thread.load.queue_ms` (gauge, attr `path` = live) — `stores/live-landing-queue.ts`, how long a grid column's fetched thread waited for its turn. Columns land one per painted frame, never while the grid glides to a column (`components/live-columns/grid-glide.ts`, at most 700 ms) or another column mounts its conversation (`column-arrival.ts`, a deferred render of at most 200 ms), the selected one first, then those in view. Every landing waits for at least one frame, so 10-20 ms is the floor. It is not part of `thread.load.paint_ms`, which starts at the store write: add both to compare with samples from before the queue.

- `thread.load.fetch` (counter; attrs `source` = data-actor|live|refresh, `mode` = full|reused|updated|changed) — emitted in `lib/thread-snapshot-reuse.ts` (and `stores/thread-store-refresh.ts` for `refresh`) for every `threads.get` that loads a thread. `reused` is a reopen served from a kept snapshot after a one-message probe; `updated` is one that read only the messages it lacked (a thread that was settled when kept); `changed` is a probe that found the thread changed and loaded it in full. A high `changed` share on settled threads means the reuse check is too strict; `threads.get` bytes per hour with few `reused` samples means opens bypass `fetchThreadForOpen`.

- `http.client.shared` (gauge, value 1; attrs `method`, `path` = route template) — emitted in `client-core/src/api-client.ts` each time a GET shares the answer of an identical GET started less than `SHARED_GET_WINDOW_MS` before, instead of going out again. Names the routes several parts of the UI ask for in the same tick: a route with many samples has two callers to merge at the source (each still parses and applies the answer).

If you add a new always-on metric/span that diagnoses a class of prod issue, add it to this list so the next agent doesn't delete it.

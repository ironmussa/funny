# Client memory diagnostics

Funny configures the opt-in memory profiler provided by
`@abbacchio/browser-transport`. Abbacchio owns sampling, bounded retention, JSONL
export, and the console lifecycle API; Funny supplies its DOM selectors, Browser
Panel counters, and the metric sink that persists a run.

The profiler is installed in development builds and in any build where OTLP is
configured (`VITE_OTLP_ENDPOINT`), because a run is only worth keeping when there
is a sink to persist it into. It stays idle by default; set
`VITE_MEMORY_PROFILER_AUTO_START=true` to start a bounded run when Funny loads.

The profiler cannot see all of Chrome's native memory. Use it together with
Abbacchio's browser monitor (see **Watch the whole process from outside**) or
Chrome Task Manager to distinguish V8/DOM retention from canvas, image decoder,
and GPU/WebGL growth.

## Start a profile

For unattended profiling, configure the client and restart the Vite server:

```bash
VITE_MEMORY_PROFILER_AUTO_START=true
```

The automatic run samples every 30 seconds, retains at most 1,440 local samples,
uses the label `memory-investigation`, and prints its `sessionId` to the console.
With `VITE_OTLP_ENDPOINT` configured, every sample is also persisted in
Abbacchio. The default remains opt-in so ordinary tabs do not create profiling
runs on every reload.

For a one-off manual run, open the browser DevTools console. The API is installed
as `window.__funnyMemory` but does not start a timer by itself:

```js
__funnyMemory.status();
__funnyMemory.start({
  intervalMs: 30_000,
  maxSamples: 1_440,
  label: 'baseline-idle',
});
```

At the default settings, the bounded history covers 12 hours. Starting a new
run clears previous samples unless `reset: false` is supplied.

`start()` and `status()` both return the run's `sessionId`. Record it — it is the
key that retrieves the run from Abbacchio later.

## Phase marks are automatic

While a run is active, Funny marks its own phase boundaries, so a long session
can be read back as phases without anyone typing in the console:

| Mark                    | Emitted from                                                |
| ----------------------- | ----------------------------------------------------------- |
| `thread-open`           | `stores/thread-store.ts`, on thread selection               |
| `browser-session-open`  | `lib/browser-session-frames.ts`, on a session's first frame |
| `browser-session-close` | `lib/browser-session-frames.ts`, on retained-frame cleanup  |
| `terminal-open`         | `components/TerminalPanel.tsx`, once xterm is attached      |
| `terminal-close`        | `components/TerminalPanel.tsx`, before `terminal.dispose()` |

They go through `markMemoryPhase()` in [lib/memory-phase.ts](../../packages/client/src/lib/memory-phase.ts),
which is a no-op unless a run is active — so there is no cost when nobody is
profiling. Add a phase there rather than calling the global directly, and keep
the list short: every mark is a full sample.

Manual marks still work for anything the app cannot know about (`__funnyMemory.mark('my-phase')`).

Useful commands:

```js
__funnyMemory.mark('thread-open');
__funnyMemory.sample('manual-checkpoint');
__funnyMemory.getSamples().at(-1);
__funnyMemory.status();
__funnyMemory.stop();
__funnyMemory.download();
__funnyMemory.clear();
```

`download()` produces newline-delimited JSON (`.jsonl`) with one sample per
line. Samples contain counts and byte totals only; they do not contain message
text, frame contents, DOM nodes, or application store objects.

## Persist and query a run

Every sample is also published to Abbacchio as `client.memory.*` gauge metrics
(`lib/memory-telemetry.ts`), so a run survives the tab. Abbacchio stores the
points in its `metrics` table; `download()` remains the local, per-sample copy
with full per-session detail.

Persistence requires an OTLP endpoint. `VITE_OTLP_ENDPOINT` enables client
telemetry in development as well as production, so a local run is persisted with
no extra flag. Set `VITE_OTLP_ENABLED=false` to opt out.

Without an endpoint the profiler still works — samples simply stay in the page
and must be exported with `download()`.

Published series, one point per sample:

| Series                                        | Source                                                  |
| --------------------------------------------- | ------------------------------------------------------- |
| `client.memory.heap.{used,total,limit}_bytes` | Chrome heap readings, omitted when unavailable          |
| `client.memory.dom.*`                         | Element, canvas, image, xterm, Monaco, row, item counts |
| `client.memory.browser_panel.totals.*`        | Browser Panel frame and decode counters                 |

Each point carries `sessionId`, `kind`, `sequence`, and `label` attributes.
Per-session Browser Panel entries (`values.browserPanel.trackedSessions`) are
deliberately not published, because one series per session id would grow metric
cardinality without bound; use the JSONL export for that detail.

To read a run back, query Abbacchio's database through `POST /api/sql`
(`GET /api/metrics` only returns the recent in-memory buffer):

```bash
curl -s localhost:4000/api/sql -H 'content-type: application/json' -d '{
  "sql": "SELECT datetime(time_unix_nano / 1000000000, '\''unixepoch'\'') AS at,
                 json_extract(attributes, '\''$.label'\'') AS label,
                 value / 1048576.0 AS used_mb
          FROM metrics
          WHERE name = '\''client.memory.heap.used_bytes'\''
            AND json_extract(attributes, '\''$.sessionId'\'') = '\''<session-id>'\''
          ORDER BY time_unix_nano"
}'
```

Do NOT use `curl` for these queries in this repository — the `rtk` shell hook
truncates its output and silently corrupts the JSON. Use the `abbacchio-query`
skill's `sql.ts` instead, which calls the same endpoint and prints a table (or
full rows with `--json`):

```bash
# Sessions with memory samples, newest first
bun .claude/skills/abbacchio-query/sql.ts "SELECT json_extract(attributes, '$.sessionId') AS session,
  COUNT(*) AS points, datetime(MAX(time_unix_nano) / 1000000000, 'unixepoch') AS last
  FROM metrics WHERE name = 'client.memory.heap.used_bytes'
  GROUP BY session ORDER BY last DESC"

# Heap used over one session, with its phase labels
bun .claude/skills/abbacchio-query/sql.ts "SELECT datetime(time_unix_nano / 1000000000, 'unixepoch') AS at,
  json_extract(attributes, '$.label') AS label, ROUND(value / 1048576.0, 1) AS used_mb
  FROM metrics WHERE name = 'client.memory.heap.used_bytes'
    AND json_extract(attributes, '$.sessionId') = '<session-id>'
  ORDER BY time_unix_nano"
```

To find leaks from these series and fix them, use the `improve-from-telemetry`
skill.

The [Abbacchio memory profiling guide](https://github.com/ironmussa/abbacchio/blob/master/docs/memory-profiling.md)
has the remaining recipes: listing runs, ranking counters by growth, and
recovering phase marks.

## Controlled experiment

### Automated soak

The preferred repeatable check runs Funny in a dedicated Playwright Chromium and
samples the complete process tree alongside CDP heap and DOM counters:

```bash
bun run profile:client:soak
```

The default run uses 20-minute idle, long-thread, Browser Panel, and terminal
phases, with five-minute release windows after closing Browser Panel and the
terminal. It requires the same admin credentials as authenticated E2E tests:

```bash
E2E_ADMIN_PASSWORD=<password> bun run profile:client:soak
```

Useful development options:

```bash
# Contract smoke; the result is intentionally inconclusive.
bun run profile:client:soak --smoke --skip-browser --skip-terminal

# Show Chromium or target another already-running Funny client.
bun run profile:client:soak --headed --base-url=http://localhost:5173
```

The harness creates and deletes its own temporary project. Results are written
under `benchmark-results/client-memory-soak/<timestamp>/`:

- `samples.jsonl` contains timestamped RSS by Chromium process role, CPU, main
  isolate heap, DOM counters, worker count, and phase.
- `summary.json` contains the options, Abbacchio session id, phase summaries,
  recovery after panel closure, and the machine-readable verdict.
- `report.md` is the concise human-readable result.

Runs shorter than five minutes per measured phase are reported as
`inconclusive`. A run is classified as likely native retention when RSS grows
by more than 128 MiB within a measured phase while the main JavaScript heap
stays within 32 MiB in that same phase.
That signal narrows the problem to workers, WASM, decoded images, canvas, GPU,
or other native buffers; it does not attribute the bytes to one of those alone.

Each raw sample contains both the complete harness tree and a Chromium-only RSS
total. Reports and verdicts use the Chromium total (browser, renderer, GPU,
utility, and zygote) and exclude Playwright and the Bun harness. Use the per-role
values in `samples.jsonl` to identify which Chromium process class moved.
Absolute values differ from Chrome Task Manager's single-tab row, while
controlled deltas remain reproducible.

Use one Chrome tab and avoid opening DevTools panels other than Console/Memory
while a phase is running. In Chrome Task Manager (`Shift+Esc`), enable the
**Memory footprint** and **JavaScript memory** columns for the Funny tab.

The phase boundaries below are marked by the application, so the sequence only
requires performing the actions. Leaving a phase running longer than the minimum
is always better than cutting it short: a rising post-GC floor needs several
samples per phase before it means anything.

1. Reload Funny, wait for the initial page to settle, then start the profiler.
2. Leave Funny idle for 20–30 minutes.
3. Open a representative long-running thread and wait another 20–30 minutes
   without the Browser Panel.
4. Open the Browser Panel on a page with ordinary visual changes and leave it
   streaming for 20–30 minutes.
5. Record Chrome Task Manager values, explicitly close the Browser Panel
   session, and wait five minutes.
6. Exercise a terminal with representative output for 20–30 minutes, then close
   the terminal.
7. Stop the profiler. The run is already stored in Abbacchio; `download()` is
   only needed for the per-session detail that metrics omit.

Record Task Manager's two memory values at every phase boundary. The browser
does not expose renderer RSS reliably to page JavaScript, so these manual
measurements are the companion to the stored time series.

For retained-heap analysis, take a DevTools **Memory > Heap snapshot** after the
initial idle phase and another after the growing phase. Trigger garbage
collection immediately before each snapshot. Do not take periodic snapshots;
snapshotting is expensive and distorts a long-running profile.

## Counters

Each sample includes:

- `heap`: Chrome's `usedJSHeapSize`, `totalJSHeapSize`, and heap limit when
  available. Other browsers record `null`.
- `dom`: element, canvas, image, xterm, Monaco editor, virtual row, and rendered
  message-item counts.
- `values.browserPanel.totals`: cumulative frame count, base64 payload characters,
  decode starts/completions/failures, and pending decodes superseded by newer
  frames.
- `values.browserPanel.trackedSessions`: bounded per-session versions of the same
  counters.
- `values.workers`: Web Workers created, terminated, and live, per kind
  (`monaco:typescript`, `file-search`, …). Counts, not bytes.

## What these counters cannot see

`performance.memory` reports **only the main isolate's heap**. It excludes:

- **Worker heaps** — each worker is its own isolate. Monaco's `ts.worker` in
  particular can be large, and Monaco keeps workers alive after editors unmount.
- **WASM linear memory** — it grows and is never returned to the OS
  (`vendor/satteri-wasm32-wasi`, loaded inside a WASI worker).
- **Chrome-native allocations** — canvas backing stores, decoded images,
  GPU/WebGL, network buffers.

A tab whose process footprint climbs into the gigabytes while `heap.used_bytes`
stays flat is the signature of this blind spot, not of a healthy tab. This has
been observed: a session sat at ~2.8 GB in Chrome's Task Manager while the
profiler reported a flat ~320 MB heap with `canvases`, `images`, `xterms`,
`monaco_editors` and every `browser_panel` counter at zero.

`performance.measureUserAgentSpecificMemory()` is the one web API that reports the
whole renderer broken down by type, workers and WASM included — but it requires
cross-origin isolation, which needs `COEP: require-corp`. Funny deliberately runs
with `COOP: same-origin-allow-popups` to keep `window.opener` working (see
packages/server/src/index.ts), so that API is unavailable here. Use the
`values.workers` counts to spot a growing isolate population, and take a **heap
snapshot of the worker's own target** in DevTools > Memory to size it — the target
selector there lists each worker separately.

The base64 payload total is cumulative traffic, not retained memory. The most
useful Browser Panel signals are the rate of `framesReceived`, the gap between
`decodesStarted` and terminal outcomes, and `decodesSuperseded`.

## Watch the whole process from outside

For what the profiler cannot see, run Abbacchio's browser monitor. It is a
separate process: it reads Chrome from the operating system, needs no change in
Funny, and keeps sampling while the tab reloads or hangs.

```bash
# From the Abbacchio repository, in packages/api. Samples every 30 seconds.
bun src/cli.ts monitor chrome

# What the last 30 minutes of samples say is wrong.
bun src/cli.ts monitor check
```

The samples are metrics in the `chrome-monitor` channel
(`chrome.process.private_bytes` per process, with `pid` and `kind`). `monitor
check` reports a renderer or GPU process above 2 GB, a jump of more than 800 MB
inside the window, and a low point that keeps climbing. It exits `3` when the
window has no samples, which means no monitor is running, not that the tab is
healthy.

Started with `--cdp-port <n>`, the monitor also reads each tab's heap, DOM
nodes, running animations and the share of time its main thread is busy, and
reports a tab that stays busy while idle. That needs Chrome started with
`--remote-debugging-port=<n> --user-data-dir=<profile>`; Chrome ignores the port
on its default profile.

A flat `client.memory.heap.used_bytes` beside a climbing
`chrome.process.private_bytes` for the tab's renderer is the blind spot above,
measured. That was the signature of the grid's memory spikes: endless spinners
repainted the page on every frame, and the garbage was rendering memory, not
JavaScript objects.

Abbacchio's `docs/chrome-monitor.md` lists every metric, rule and option.

## Interpretation

| Observation                                                    | Likely direction                                                                           |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Post-GC JavaScript heap rises with stable DOM counts           | JavaScript objects or strings are retained; compare heap snapshot dominators and retainers |
| DOM elements/listeners rise with navigation                    | Mounted or detached component/listener lifecycle                                           |
| Memory footprint rises while JavaScript heap and DOM stay flat | Canvas backing stores, decoded images, network buffers, or GPU/WebGL memory                |
| Growth begins only during `browser-open`                       | Browser Panel frame/decode pipeline                                                        |
| Decode starts increasingly exceed completions/failures         | Image decode backlog or cancellation pressure                                              |
| Memory drops after closing the Browser Panel session           | Frame, image, or canvas resources associated with the session                              |
| Growth begins only with terminal output                        | xterm buffer or WebGL renderer path                                                        |

One rising measurement is not enough to call a leak. Compare slopes between
phases and prioritize values measured after the application has been idle long
enough for garbage collection.

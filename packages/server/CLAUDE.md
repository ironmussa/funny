# packages/server — CLAUDE.md

## Logging & Telemetry

**Always send logs to Abbacchio.** When adding new functionality, error handling, or debug output, use the existing logger and telemetry utilities so that logs, metrics, and traces are sent to Abbacchio via OTLP.

- **Logs:** Use `log` from `src/lib/logger.ts` (Winston with `AbbacchioWinstonTransport`). Always include a `namespace` field to identify the module.
- **Metrics/Traces:** Use `metric()`, `startSpan()`, and related helpers from `src/lib/telemetry.ts` (`@abbacchio/transport`).
- Do NOT use bare `console.log` / `console.error` — always prefer the structured logger so output reaches Abbacchio.
- **Trace links are automatic inside a request.** `middleware/tracing.ts` continues the browser's `traceparent` and runs the handlers inside its span (`@funny/shared/lib/trace-context`): logs and `startSpan()` join it, and `GrpcRunnerRequestAdapter` sends it to the runner. Work that is not part of a request (sweeps, timers) wraps itself in `runWithTrace(span, …)`.
- `process.event_loop.lag` (gauge, ms; `@funny/shared/lib/event-loop-lag`) has one point per block of the event loop of 100 ms or more. None during a slow spell means the process was free and the time went to what it waited for.
- `process.event_loop.sync_call` (gauge, ms, attribute `operation`; `@funny/shared/lib/slow-sync-call`) names a synchronous call of 100 ms or more: a SQLite statement, transaction or commit, a WAL checkpoint. Nested calls each have a point, so do not add them up. Wrap other synchronous work that can be slow in `timeSyncCall`, with a name that carries no data.
- The `abbacchio/*` lint rules check this (`tools/oxlint/abbacchio`): a unit on every metric, no ids in its attributes, spans ended, the caught error in the log. New log messages are constant, with their values as fields.
- When creating new services or route handlers, add relevant spans and metrics (e.g., request duration, error counts).

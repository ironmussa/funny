# packages/runtime — CLAUDE.md

## Logging & Telemetry

**Always send logs to Abbacchio.** When adding new functionality, error handling, or debug output, use the existing logger and telemetry utilities so that logs, metrics, and traces are sent to Abbacchio via OTLP.

- **Logs:** Use `log` from `src/lib/logger.ts` (Winston with `AbbacchioWinstonTransport`). Always include a `namespace` field to identify the module.
- **Metrics/Traces:** Use `metric()`, `startSpan()`, `recordHistogram()`, and related helpers from `src/lib/telemetry.ts` (`@abbacchio/transport`). Use thread-scoped trace context (`setThreadTrace`, `getThreadTrace`) to correlate spans across modules.
- Do NOT use bare `console.log` / `console.error` — always prefer the structured logger so output reaches Abbacchio.
- **Trace links are automatic inside a request** (`middleware/tracing.ts`): logs and `startSpan()` join it. Outside of one, a log with a `threadId` joins its thread's agent run.
- The `abbacchio/*` lint rules check this (`tools/oxlint/abbacchio`): a unit on every metric, no ids in its attributes, spans ended, the caught error in the log. New log messages are constant, with their values as fields.
- When creating new services, handlers, or agent integrations, add relevant spans and metrics (e.g., agent run duration, tool call counts, error rates).

// What a test run did, sent to Abbacchio as the `funny-tests` channel.
//
// A push runs the suites side by side, and a test that starts real processes
// (git, a browser, a server) can fail there only because the machine was busy.
// Its output scrolls away with the hook, so the next push has no record of
// which test failed, in which suite, at what concurrency. These records keep
// it: a flaky test is the one with failures across runs whose other tests pass.
//
//   tests.suite.duration_ms  gauge    one per suite: result, counts, concurrency, workers
//   tests.test.failed        counter  one per failed test: suite, file, test
//   tests.slow_ms            gauge    one per file or test of SLOW_TEST_MS or more
//   "Test failed"            warn log one per failed test, with its message
//
// Sent only when OTLP_ENDPOINT is set (bun reads the repository's `.env`), and
// never allowed to fail or delay a run: one request per kind, two seconds each.

import type { SuiteCounts } from '../packages/shared/src/checks';

const SERVICE_NAME = 'funny-tests';
const SEND_TIMEOUT_MS = 2_000;
const NAME_MAX = 200;
const MESSAGE_MAX = 500;

type AttributeValue = string | number | boolean | undefined;
type Attributes = Record<string, AttributeValue>;

interface MetricPoint {
  name: string;
  type: 'sum' | 'gauge';
  unit?: string;
  value: number;
  attributes: Attributes;
}

interface LogRecord {
  message: string;
  attributes: Attributes;
}

/** The records of one run, ready to send. */
export interface TestTelemetry {
  metrics: MetricPoint[];
  logs: LogRecord[];
}

/** One finished suite, as the runner knows it. */
export interface SuiteOutcome {
  suite: string;
  code: number;
  durationMs: number;
  /** Ran only the test files a test-impact map selected. */
  narrowed: boolean;
  /** What the output parser counted; absent when the suite printed nothing it knows. */
  counts?: Pick<SuiteCounts, 'passed' | 'failed' | 'skipped' | 'failures' | 'slow'>;
  /** Test files that failed beside other suites and passed when re-run alone. */
  flakyFiles?: readonly string[];
}

/** What every record of a run carries. */
export interface RunContext {
  runId: string;
  /** `pre-push` or `manual`. */
  trigger: string;
  /** Suites running at once. */
  concurrency: number;
  /** Workers each `bun test --parallel` suite got; absent when bun chose. */
  workers?: number;
  timeoutScale: number;
}

const cut = (value: string, max: number) => (value.length > max ? value.slice(0, max) : value);

/** The records for the suites of one run. */
export function testTelemetry(run: RunContext, outcomes: readonly SuiteOutcome[]): TestTelemetry {
  const shared = {
    run_id: run.runId,
    trigger: run.trigger,
    concurrency: run.concurrency,
    workers: run.workers,
    timeout_scale: run.timeoutScale,
    platform: process.platform,
  };
  const metrics: MetricPoint[] = [];
  const logs: LogRecord[] = [];
  for (const outcome of outcomes) {
    const suite = { ...shared, suite: outcome.suite };
    metrics.push({
      name: 'tests.suite.duration_ms',
      type: 'gauge',
      unit: 'ms',
      value: Math.round(outcome.durationMs),
      attributes: {
        ...suite,
        result: outcome.code === 0 ? 'pass' : 'fail',
        narrowed: outcome.narrowed,
        passed: outcome.counts?.passed,
        failed: outcome.counts?.failed,
        skipped: outcome.counts?.skipped,
      },
    });
    for (const failure of outcome.counts?.failures ?? []) {
      const test = { ...suite, file: failure.file, test: cut(failure.name, NAME_MAX) };
      metrics.push({ name: 'tests.test.failed', type: 'sum', value: 1, attributes: test });
      logs.push({
        message: 'Test failed',
        attributes: {
          ...test,
          namespace: 'tests',
          line: failure.line,
          error: failure.message ? cut(failure.message, MESSAGE_MAX) : undefined,
        },
      });
    }
    for (const file of outcome.flakyFiles ?? []) {
      // Failed under the load of the other suites, passed alone: which files keep doing it.
      metrics.push({
        name: 'tests.file.flaky',
        type: 'sum',
        value: 1,
        attributes: { ...suite, file },
      });
    }
    for (const slow of outcome.counts?.slow ?? []) {
      metrics.push({
        name: 'tests.slow_ms',
        type: 'gauge',
        unit: 'ms',
        value: Math.round(slow.durationMs),
        attributes: { ...suite, kind: slow.kind, name: cut(slow.name, NAME_MAX) },
      });
    }
  }
  return { metrics, logs };
}

type PresentValue = string | number | boolean;
const isText = (value: PresentValue): value is string => typeof value === 'string';
const isFlag = (value: PresentValue): value is boolean => typeof value === 'boolean';

function otlpValue(value: PresentValue) {
  if (isText(value)) return { stringValue: value };
  if (isFlag(value)) return { boolValue: value };
  return Number.isInteger(value) ? { intValue: value } : { doubleValue: value };
}

function otlpAttributes(attributes: Attributes) {
  return Object.entries(attributes).flatMap(([key, value]) =>
    value === undefined ? [] : [{ key, value: otlpValue(value) }],
  );
}

const RESOURCE = { attributes: otlpAttributes({ 'service.name': SERVICE_NAME }) };
const SCOPE = { name: 'funny/scripts/test-telemetry' };

/** The OTLP/JSON bodies for `/v1/metrics` and `/v1/logs`; null for a kind with no records. */
export function otlpBodies(telemetry: TestTelemetry, now = Date.now()) {
  const timeUnixNano = String(now * 1_000_000);
  const byName = new Map<string, MetricPoint[]>();
  for (const point of telemetry.metrics) {
    byName.set(point.name, [...(byName.get(point.name) ?? []), point]);
  }
  const metrics = [...byName].map(([name, points]) => {
    const dataPoints = points.map((point) => ({
      timeUnixNano,
      asDouble: point.value,
      attributes: otlpAttributes(point.attributes),
    }));
    const head = { name, description: '', unit: points[0].unit ?? '' };
    return points[0].type === 'sum'
      ? { ...head, sum: { dataPoints, aggregationTemporality: 2, isMonotonic: true } }
      : { ...head, gauge: { dataPoints } };
  });
  const logRecords = telemetry.logs.map((record) => ({
    timeUnixNano,
    observedTimeUnixNano: timeUnixNano,
    severityNumber: 13,
    severityText: 'WARN',
    body: { stringValue: record.message },
    attributes: otlpAttributes(record.attributes),
  }));
  return {
    metrics: metrics.length
      ? { resourceMetrics: [{ resource: RESOURCE, scopeMetrics: [{ scope: SCOPE, metrics }] }] }
      : null,
    logs: logRecords.length
      ? { resourceLogs: [{ resource: RESOURCE, scopeLogs: [{ scope: SCOPE, logRecords }] }] }
      : null,
  };
}

/**
 * The endpoint to send to, or null when telemetry is off: no `OTLP_ENDPOINT`,
 * or this process is itself a test (the runner's own tests run made-up suites).
 */
export function telemetryEndpoint(env: Record<string, string | undefined>): string | null {
  if (env.NODE_ENV === 'test') return null;
  const endpoint = env.OTLP_ENDPOINT?.trim().replace(/\/+$/, '');
  return endpoint ? endpoint : null;
}

/**
 * Sends a run's records. Resolves whatever happens: an endpoint that is down,
 * slow or refuses must not change a run's result or hold a push.
 */
export async function sendTestTelemetry(
  telemetry: TestTelemetry,
  endpoint: string | null = telemetryEndpoint(process.env),
  send: typeof fetch = fetch,
): Promise<void> {
  if (!endpoint) return;
  const bodies = otlpBodies(telemetry);
  const post = async (path: string, body: string | null) => {
    if (!body) return;
    try {
      await send(`${endpoint}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
    } catch {
      // Nothing listens, or it took too long: the run's result stands.
    }
  };
  await Promise.all([
    post('/v1/metrics', bodies.metrics && JSON.stringify(bodies.metrics)),
    post('/v1/logs', bodies.logs && JSON.stringify(bodies.logs)),
  ]);
}

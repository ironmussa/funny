import { describe, expect, test } from 'bun:test';

import {
  otlpBodies,
  type RunContext,
  sendTestTelemetry,
  telemetryEndpoint,
  testTelemetry,
} from '../test-telemetry';

const RUN: RunContext = {
  runId: 'run-1',
  trigger: 'pre-push',
  concurrency: 4,
  workers: 5,
  timeoutScale: 4,
};

const telemetry = () =>
  testTelemetry(RUN, [
    { suite: '@funny/shared', code: 0, durationMs: 11_100.4, narrowed: false },
    {
      suite: '@funny/core',
      code: 1,
      durationMs: 309_800,
      narrowed: true,
      counts: {
        passed: 40,
        failed: 1,
        skipped: 2,
        failures: [
          {
            name: 'checkBranchConflicts > reports the pairs that conflict',
            file: 'src/__tests__/git-branch-conflicts.test.ts',
            line: 74,
            message: 'this test timed out after 30000ms.',
          },
        ],
        slow: [{ kind: 'test', name: 'a slow one', durationMs: 30_600.64 }],
      },
    },
  ]);

describe('testTelemetry', () => {
  test('one duration per suite, with the result, the counts and how the run was sized', () => {
    const durations = telemetry().metrics.filter((m) => m.name === 'tests.suite.duration_ms');
    expect(durations.map((m) => m.value)).toEqual([11_100, 309_800]);
    expect(durations[1].attributes).toMatchObject({
      run_id: 'run-1',
      trigger: 'pre-push',
      concurrency: 4,
      workers: 5,
      timeout_scale: 4,
      suite: '@funny/core',
      result: 'fail',
      narrowed: true,
      passed: 40,
      failed: 1,
      skipped: 2,
    });
    expect(durations[0].attributes).toMatchObject({ suite: '@funny/shared', result: 'pass' });
  });

  test('one counter and one warning per failed test, naming its suite, file and test', () => {
    const { metrics, logs } = telemetry();
    const failed = metrics.filter((m) => m.name === 'tests.test.failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ type: 'sum', value: 1 });
    expect(failed[0].attributes).toMatchObject({
      suite: '@funny/core',
      file: 'src/__tests__/git-branch-conflicts.test.ts',
      test: 'checkBranchConflicts > reports the pairs that conflict',
      concurrency: 4,
    });
    expect(logs).toHaveLength(1);
    expect(logs[0].message).toBe('Test failed');
    expect(logs[0].attributes).toMatchObject({
      namespace: 'tests',
      line: 74,
      error: 'this test timed out after 30000ms.',
    });
  });

  test('a slow file or test is a gauge of its duration', () => {
    const slow = telemetry().metrics.filter((m) => m.name === 'tests.slow_ms');
    expect(slow.map((m) => [m.value, m.attributes.kind, m.attributes.name])).toEqual([
      [30_601, 'test', 'a slow one'],
    ]);
  });

  test('a long test name and a long error are cut', () => {
    const { metrics, logs } = testTelemetry(RUN, [
      {
        suite: 's',
        code: 1,
        durationMs: 1,
        narrowed: false,
        counts: {
          passed: 0,
          failed: 1,
          skipped: 0,
          failures: [{ name: 'n'.repeat(900), message: 'm'.repeat(900) }],
          slow: [],
        },
      },
    ]);
    const failed = metrics.find((m) => m.name === 'tests.test.failed');
    expect(String(failed?.attributes.test)).toHaveLength(200);
    expect(String(logs[0].attributes.error)).toHaveLength(500);
  });
});

describe('otlpBodies', () => {
  test('groups points by metric, as the funny-tests service, and drops absent attributes', () => {
    const bodies = otlpBodies(telemetry(), 1_000);
    const resource = bodies.metrics?.resourceMetrics[0];
    expect(resource?.resource.attributes).toEqual([
      { key: 'service.name', value: { stringValue: 'funny-tests' } },
    ]);
    const metrics = resource?.scopeMetrics[0].metrics ?? [];
    expect(metrics.map((m) => m.name)).toEqual([
      'tests.suite.duration_ms',
      'tests.test.failed',
      'tests.slow_ms',
    ]);
    const durations = metrics[0];
    expect('gauge' in durations && durations.gauge.dataPoints).toHaveLength(2);
    const first = 'gauge' in durations ? durations.gauge.dataPoints[0] : undefined;
    expect(first?.timeUnixNano).toBe('1000000000');
    // The suite that printed nothing has no counts: those attributes are absent.
    expect(first?.attributes.map((a) => a.key)).not.toContain('passed');
    expect(first?.attributes).toContainEqual({ key: 'concurrency', value: { intValue: 4 } });
    expect(first?.attributes).toContainEqual({ key: 'narrowed', value: { boolValue: false } });
    expect('sum' in metrics[1] && metrics[1].sum.isMonotonic).toBe(true);

    const record = bodies.logs?.resourceLogs[0].scopeLogs[0].logRecords[0];
    expect(record).toMatchObject({ severityText: 'WARN', body: { stringValue: 'Test failed' } });
  });

  test('a run with no failed test has no log body', () => {
    const bodies = otlpBodies(
      testTelemetry(RUN, [{ suite: 's', code: 0, durationMs: 5, narrowed: false }]),
    );
    expect(bodies.logs).toBeNull();
    expect(bodies.metrics).not.toBeNull();
  });
});

describe('telemetryEndpoint', () => {
  test('is the configured endpoint without a trailing slash', () => {
    expect(telemetryEndpoint({ OTLP_ENDPOINT: ' http://localhost:4000/ ' })).toBe(
      'http://localhost:4000',
    );
  });

  test('is off without an endpoint, and inside a test process', () => {
    expect(telemetryEndpoint({})).toBeNull();
    expect(telemetryEndpoint({ OTLP_ENDPOINT: '  ' })).toBeNull();
    expect(
      telemetryEndpoint({ OTLP_ENDPOINT: 'http://localhost:4000', NODE_ENV: 'test' }),
    ).toBeNull();
  });
});

describe('sendTestTelemetry', () => {
  test('posts the metrics and the logs to the endpoint', async () => {
    const posted: string[] = [];
    const send = (async (url: string | URL | Request) => {
      posted.push(String(url));
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    await sendTestTelemetry(telemetry(), 'http://abbacchio.test', send);
    expect(posted.sort()).toEqual([
      'http://abbacchio.test/v1/logs',
      'http://abbacchio.test/v1/metrics',
    ]);
  });

  test('sends nothing without an endpoint', async () => {
    let calls = 0;
    const send = (async () => {
      calls++;
      return new Response(null);
    }) as typeof fetch;
    await sendTestTelemetry(telemetry(), null, send);
    expect(calls).toBe(0);
  });

  test('an endpoint that is down does not fail the run', async () => {
    const send = (async () => {
      throw new Error('connection refused');
    }) as typeof fetch;
    await expect(
      sendTestTelemetry(telemetry(), 'http://abbacchio.test', send),
    ).resolves.toBeUndefined();
  });
});

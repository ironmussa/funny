import { describe, expect, test, vi } from 'bun:test';

import { checkRunOutcome, recordCheckRun } from '../../../services/checks/check-run-metric.js';

const step = (tool: string) => ({ name: tool, command: tool, tool }) as never;

describe('recordCheckRun', () => {
  test('records the run duration with kind, tool and outcome', () => {
    const record = vi.fn();
    recordCheckRun(
      { kind: 'test', steps: [step('bun-test')] },
      { exitCode: 0, durationMs: 1234 } as never,
      record,
    );
    expect(record).toHaveBeenCalledWith('checks.run.duration', 1234, {
      unit: 'ms',
      attributes: { kind: 'test', tool: 'bun-test', outcome: 'passed' },
    });
  });

  test('a task plan names each tool once, sorted', () => {
    const record = vi.fn();
    recordCheckRun(
      { kind: 'verify', steps: [step('tsc'), step('oxlint'), step('tsc')] },
      { exitCode: 2, durationMs: 10 } as never,
      record,
    );
    expect(record.mock.calls[0]![2].attributes).toEqual({
      kind: 'verify',
      tool: 'oxlint,tsc',
      outcome: 'failed',
    });
  });

  test('a stopped run is cancelled or timeout, whatever its exit code', () => {
    expect(checkRunOutcome({ exitCode: 0, durationMs: 1, stopped: 'cancelled' } as never)).toBe(
      'cancelled',
    );
    expect(checkRunOutcome({ exitCode: 1, durationMs: 1, stopped: 'timeout' } as never)).toBe(
      'timeout',
    );
    expect(checkRunOutcome({ exitCode: 1, durationMs: 1 } as never)).toBe('failed');
  });
});

import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

const metric = (() => vi.fn())();
const info = (() => vi.fn())();
mock.module('../../../lib/telemetry.js', () => ({ metric }));
mock.module('../../../lib/logger.js', () => ({ log: { info } }));

import { recordBashCheck } from '../../../services/checks/bash-check-metric.js';

beforeEach(() => {
  metric.mockReset();
  info.mockReset();
});

describe('recordBashCheck', () => {
  test('a check the redirect catches is counted, without a log', () => {
    recordBashCheck('t1', {
      name: 'Bash',
      input: { command: 'npx vitest run src/a.test.ts 2>&1 | tail -20' },
    });
    expect(metric).toHaveBeenCalledWith('checks.bash_check', 1, {
      unit: '1',
      attributes: { kind: 'test', tool: 'vitest', redirectable: true },
    });
    expect(info).not.toHaveBeenCalled();
  });

  test('a check that escapes it is counted and logged with its command', () => {
    const command = 'bun test $(find src -name "*.test.ts")';
    recordBashCheck('t1', { name: 'Bash', input: { command } });
    expect(metric).toHaveBeenCalledWith('checks.bash_check', 1, {
      unit: '1',
      attributes: { kind: 'test', tool: 'bun-test', redirectable: false },
    });
    expect(info).toHaveBeenCalledWith(
      'check run through Bash, not redirectable',
      expect.objectContaining({ threadId: 't1', command }),
    );
  });

  test('anything that is not a Bash check is ignored', () => {
    recordBashCheck('t1', { name: 'Bash', input: { command: 'git status' } });
    recordBashCheck('t1', { name: 'Bash', input: undefined });
    recordBashCheck('t1', { name: 'Read', input: { command: 'npx vitest run' } });
    expect(metric).not.toHaveBeenCalled();
  });
});

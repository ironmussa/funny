import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mocks = (() => ({ info: vi.fn(), metric: vi.fn() }))();
mock.module('../../lib/logger.js', () => ({ log: { info: mocks.info, warn: vi.fn() } }));
mock.module('../../lib/telemetry.js', () => ({ metric: mocks.metric }));

import {
  ClaudeCodeStartError,
  forgetReportedClaudeExecutable,
  resetClaudeExecutableCache,
  resolveClaudeExecutable,
} from '@funny/core/agents/claude-executable';

import {
  countRefusedClaudeStart,
  logClaudeExecutableChanges,
} from '../../utils/claude-executable.js';

function fakeClaude(version: string): { dir: string; path: string } {
  const dir = mkdtempSync(join(tmpdir(), 'claude-exe-log-'));
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'claude');
  writeFileSync(path, `${version}\n`);
  chmodSync(path, 0o755);
  return { dir, path };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetClaudeExecutableCache();
  forgetReportedClaudeExecutable();
});

describe('the claude-executable log line', () => {
  test('two resolutions of the same file log once; a change logs again', () => {
    logClaudeExecutableChanges();
    const { dir, path } = fakeClaude('2.1.400');
    const inputs = {
      env: { PATH: dir },
      dataDir: join(dir, 'data'),
      assetsDir: null,
      commonLocations: [],
      probeVersion: () => '2.1.400 (Claude Code)',
    };
    resolveClaudeExecutable(inputs);
    resolveClaudeExecutable(inputs);
    expect(mocks.info).toHaveBeenCalledTimes(1);
    expect(mocks.info).toHaveBeenCalledWith(
      'Claude Code executable',
      expect.objectContaining({
        namespace: 'claude-executable',
        path,
        version: '2.1.400',
        source: 'user',
      }),
    );

    writeFileSync(path, 'a newer build\n');
    resolveClaudeExecutable({ ...inputs, probeVersion: () => '2.1.401 (Claude Code)' });
    expect(mocks.info).toHaveBeenCalledTimes(2);
    expect(mocks.info.mock.calls[1][1]).toMatchObject({ version: '2.1.401' });
  });
});

describe('agent.start.refused', () => {
  test.each([
    'claude-code-missing',
    'claude-code-too-old-for-model',
    'claude-code-too-old-for-read-only',
  ] as const)('counts %s with its reason', (reason) => {
    countRefusedClaudeStart(new ClaudeCodeStartError(reason, 'refused'));
    expect(mocks.metric).toHaveBeenCalledWith('agent.start.refused', 1, {
      unit: '1',
      type: 'sum',
      attributes: { reason },
    });
  });

  test('counts nothing for any other error', () => {
    countRefusedClaudeStart(new Error('the provider failed mid-turn'));
    expect(mocks.metric).not.toHaveBeenCalled();
  });
});

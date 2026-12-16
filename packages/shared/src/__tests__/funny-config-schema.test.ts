import { describe, expect, test } from 'bun:test';

import {
  funnyProjectConfigSchema,
  postCreateEntryCommand,
  postCreateEntryQueue,
  withPostCreateCommand,
} from '../funny-config-schema';

describe('funnyProjectConfigSchema', () => {
  test('accepts known .funny.json fields and preserves unknown fields', () => {
    const parsed = funnyProjectConfigSchema.safeParse({
      envFiles: ['.env'],
      portGroups: [{ name: 'web', basePort: 3000, envVars: ['PORT'] }],
      postCreate: ['bun install'],
      processes: [{ name: 'dev', command: 'bun run dev' }],
      automations: [{ name: 'daily', prompt: 'check status', schedule: '0 9 * * *' }],
      pluginField: true,
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.pluginField).toBe(true);
  });

  test('rejects malformed known fields', () => {
    expect(
      funnyProjectConfigSchema.safeParse({
        portGroups: [{ name: '', basePort: 3000, envVars: ['PORT'] }],
      }).success,
    ).toBe(false);
  });
});

describe('setup and postCreate entries (worktree-setup-queue)', () => {
  test('accepts object postCreate entries and a setup block', () => {
    const parsed = funnyProjectConfigSchema.safeParse({
      postCreate: ['bun install', { cmd: 'bun run codegen', queue: 'install' }],
      setup: { concurrency: 3, timeoutMs: 300_000, retries: 2, queues: { install: 1 } },
    });
    expect(parsed.success).toBe(true);
  });

  test('an out-of-range setup value does not discard the file', () => {
    expect(funnyProjectConfigSchema.safeParse({ setup: { concurrency: 0 } }).success).toBe(true);
  });

  test('editing a command keeps the queue its entry names', () => {
    expect(withPostCreateCommand({ cmd: 'a', queue: 'install' }, 'b')).toEqual({
      cmd: 'b',
      queue: 'install',
    });
    expect(withPostCreateCommand('a', 'b')).toBe('b');
    expect(postCreateEntryCommand({ cmd: 'x', queue: 'q' })).toBe('x');
    expect(postCreateEntryQueue('x')).toBeUndefined();
    expect(postCreateEntryQueue({ cmd: 'x', queue: 'q' })).toBe('q');
  });
});

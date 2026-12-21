import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { resolve } from 'path';

import {
  funnyProjectConfigSchema,
  postCreateEntryCommand,
  postCreateEntryQueue,
  sparseExcludePatterns,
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

describe('worktree.exclude', () => {
  test('a malformed worktree key reads as absent and keeps the rest of the file', () => {
    const parsed = funnyProjectConfigSchema.safeParse({
      postCreate: ['bun install'],
      worktree: { exclude: 'design/art/' },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.worktree).toBeUndefined();
      expect(parsed.data.postCreate).toEqual(['bun install']);
    }
  });

  test.each([
    ['no worktree key', undefined, [], []],
    ['an empty list', [], [], []],
    ['a folder', ['design/art/'], ['/*', '!/design/art/'], []],
    ['a leading slash is the repository root', ['/design/art/'], ['/*', '!/design/art/'], []],
    ['a file pattern', ['*.mp4'], ['/*', '!/*.mp4'], []],
    ['duplicates are written once', ['a/', '/a/'], ['/*', '!/a/'], []],
    ['empty', ['', '  '], [], ['', '  ']],
    ['a .. segment', ['../outside', 'a/../b'], [], ['../outside', 'a/../b']],
    ['a leading dash', ['-rf'], [], ['-rf']],
    ['a leading bang', ['!keep/'], [], ['!keep/']],
    ['a line break', ['a/\n!/b/', 'c\r'], [], ['a/\n!/b/', 'c\r']],
    ['absolute paths', ['//server/x', 'C:/x', '\\\\x'], [], ['//server/x', 'C:/x', '\\\\x']],
    ['the whole tree', ['/', '*', '/**/'], [], ['/', '*', '/**/']],
    [
      'bad entries among good ones',
      ['design/art/', '../outside', '-rf'],
      ['/*', '!/design/art/'],
      ['../outside', '-rf'],
    ],
  ])('%s', (_name, exclude, patterns, ignored) => {
    const config = exclude === undefined ? {} : { worktree: { exclude } };
    expect(sparseExcludePatterns(config)).toEqual({ patterns, ignored });
  });

  test('a null config gives a full checkout', () => {
    expect(sparseExcludePatterns(null)).toEqual({ patterns: [], ignored: [] });
  });
});

describe('the documented worktree.exclude example', () => {
  test('parses and gives the patterns the doc describes', () => {
    const doc = readFileSync(
      resolve(import.meta.dir, '../../../../openwiki/domain/threads-and-worktrees.md'),
      'utf-8',
    );
    const example = /```json\s*(\{ "worktree"[^\n]*\})\s*```/.exec(doc)?.[1];
    expect(example).toBeDefined();
    const parsed = funnyProjectConfigSchema.parse(JSON.parse(example!));
    expect(sparseExcludePatterns(parsed)).toEqual({
      patterns: ['/*', '!/production/qa/', '!/design/art/', '!/*.mp4'],
      ignored: [],
    });
  });
});

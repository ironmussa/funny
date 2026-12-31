import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { resolve } from 'path';

import { declaredChecks } from '../checks';
import {
  checkFunnyProjectConfig,
  FUNNY_CONFIG_SCHEMA_URL,
  funnyConfigJsonSchema,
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

describe('checkFunnyProjectConfig', () => {
  test('a wrong type is an error that names its path, and drops the config', () => {
    const check = checkFunnyProjectConfig(
      JSON.stringify({ postCreate: ['ok', 3], portGroups: [{ name: 'web' }] }),
    );
    expect(check.config).toBeNull();
    expect(check.errors.some((e) => e.startsWith('postCreate[1]:'))).toBe(true);
    expect(check.errors.some((e) => e.startsWith('portGroups[0].basePort:'))).toBe(true);
  });

  test('bad JSON and a non-object root are errors', () => {
    expect(checkFunnyProjectConfig('{').errors[0]).toStartWith('invalid JSON');
    expect(checkFunnyProjectConfig('[]').errors[0]).toStartWith('(root):');
  });

  test('parts funny ignores are warnings, and the config is kept', () => {
    const check = checkFunnyProjectConfig(
      JSON.stringify({
        $schema: FUNNY_CONFIG_SCHEMA_URL,
        envfiles: ['.env'],
        worktree: 'x',
        setup: { retries: 9, queues: { install: 0 } },
        postCreate: ['  '],
        portGroups: [{ name: 'web', basePort: 3000, envVars: ['PORT'] }],
      }),
    );
    expect(check.errors).toEqual([]);
    expect(check.config).not.toBeNull();
    expect(check.warnings).toEqual([
      'unknown key "envfiles" is ignored; did you mean "envFiles"?',
      'worktree is malformed: it is ignored and worktrees are full checkouts',
      'setup.retries = 9 is outside 0-3: the default is used',
      'setup.queues.install = 0 is outside 1-16: the default is used',
      'postCreate[0] is blank: it is skipped',
    ]);
  });

  test('a mistake in checks is a warning, and the rest of the file is used', () => {
    const check = checkFunnyProjectConfig(
      JSON.stringify({
        postCreate: ['make deps'],
        checks: {
          test: { command: 'make test', scope: 'FILES={}', filter: '--only' },
          lint: 3,
          build: ' ',
          format: { command: 'fmt', scope: '"{}"' },
          tests: 'x',
        },
      }),
    );
    expect(check.errors).toEqual([]);
    expect(check.config?.postCreate).toEqual(['make deps']);
    expect([...check.warnings].sort()).toEqual([
      'checks.build is blank: it is ignored',
      'checks.format.scope has {} inside quotes (funny quotes the value): it is ignored',
      'checks.lint is malformed: it is ignored',
      'checks.test.filter has no {}: it is ignored',
      'checks.tests is not a kind of check (test, typecheck, lint, format, build, verify): it is ignored',
    ]);
    expect(declaredChecks(check.config)).toEqual({
      test: { command: 'make test', scope: 'FILES={}', filter: undefined },
      format: { command: 'fmt', scope: undefined, filter: undefined },
    });
    expect(checkFunnyProjectConfig('{"checks":"make"}').warnings).toEqual([
      'checks is malformed: it is ignored',
    ]);
  });

  test("the repository's own .funny.json is clean", () => {
    const raw = readFileSync(resolve(import.meta.dir, '../../../../.funny.json'), 'utf-8');
    expect(checkFunnyProjectConfig(raw)).toMatchObject({ errors: [], warnings: [] });
  });
});

test('funny.schema.json is generated from the current schema', () => {
  // Regenerate with: bun scripts/generate-funny-config-schema.ts
  const committed = readFileSync(resolve(import.meta.dir, '../../funny.schema.json'), 'utf-8');
  expect(JSON.parse(committed)).toEqual(funnyConfigJsonSchema());
});

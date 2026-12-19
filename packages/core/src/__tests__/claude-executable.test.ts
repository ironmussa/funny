import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { err, ok } from 'neverthrow';

import {
  ClaudeCodeStartError,
  claudeCodeRefusalOf,
  claudeExecutableForStart,
  describeClaudeExecutableError,
  isClaudeExecutableOld,
  observeClaudeExecutable,
  forgetReportedClaudeExecutable,
  resetClaudeExecutableCache,
  resolveClaudeExecutable,
  type ClaudeExecutable,
  type ClaudeExecutableError,
  type ClaudeExecutableInputs,
} from '../agents/claude-executable.js';

const MIN = '2.1.322';
let root: string;
let probes: string[];

/** A fake executable whose `--version` the test's probe reads from its first line. */
function executable(dir: string, version: string | null, name = 'claude'): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, `${version ?? 'broken'}\n`);
  chmodSync(path, 0o755);
  return path;
}

function inputs(over: Partial<ClaudeExecutableInputs> = {}): ClaudeExecutableInputs {
  return {
    env: { PATH: '' },
    dataDir: join(root, 'data'),
    assetsDir: null,
    home: join(root, 'home'),
    platform: 'linux',
    minimum: MIN,
    commonLocations: [],
    probeVersion: (path) => {
      probes.push(path);
      const line = readFileSync(path, 'utf8').split('\n')[0];
      return line === 'broken' ? null : `${line} (Claude Code)`;
    },
    ...over,
  };
}

const funnyBin = () => join(root, 'data', 'provider-tools', 'node_modules', '.bin');

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'claude-exe-'));
  probes = [];
  resetClaudeExecutableCache();
  forgetReportedClaudeExecutable();
  observeClaudeExecutable(null);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  observeClaudeExecutable(null);
});

describe('which executable a runner uses', () => {
  test("the user's own install on PATH", () => {
    const user = executable(join(root, 'bin'), '2.1.400');
    executable(funnyBin(), '2.1.350');
    const result = resolveClaudeExecutable(inputs({ env: { PATH: join(root, 'bin') } }));
    expect(result._unsafeUnwrap()).toEqual({ path: user, version: '2.1.400', source: 'user' });
  });

  test("funny's own directory on PATH is not the user's install", () => {
    const funny = executable(funnyBin(), '2.1.350');
    const user = executable(join(root, 'bin'), '2.1.400');
    const result = resolveClaudeExecutable(
      inputs({ env: { PATH: [funnyBin(), join(root, 'bin')].join(':') } }),
    );
    expect(result._unsafeUnwrap()).toMatchObject({ path: user, source: 'user' });
    expect(funny).not.toBe(user);
  });

  test("only funny's own install exists", () => {
    const funny = executable(funnyBin(), '2.1.350');
    const result = resolveClaudeExecutable(inputs({ env: { PATH: funnyBin() } }));
    expect(result._unsafeUnwrap()).toEqual({ path: funny, version: '2.1.350', source: 'funny' });
  });

  test('a common install location is used when PATH has none', () => {
    const user = executable(join(root, 'home', '.local', 'bin'), '2.1.400');
    const result = resolveClaudeExecutable(inputs({ commonLocations: [user] }));
    expect(result._unsafeUnwrap()).toMatchObject({ path: user, source: 'user' });
  });

  test('the claude beside a standalone executable comes before the user install', () => {
    const beside = executable(join(root, 'assets'), '2.1.330');
    executable(join(root, 'bin'), '2.1.400');
    const result = resolveClaudeExecutable(
      inputs({ assetsDir: join(root, 'assets'), env: { PATH: join(root, 'bin') } }),
    );
    expect(result._unsafeUnwrap()).toMatchObject({ path: beside, source: 'beside-executable' });
  });

  test('an explicit path wins', () => {
    const explicit = executable(join(root, 'pinned'), '2.1.322');
    executable(join(root, 'bin'), '2.1.400');
    const result = resolveClaudeExecutable(
      inputs({ env: { CLAUDE_BINARY_PATH: explicit, PATH: join(root, 'bin') } }),
    );
    expect(result._unsafeUnwrap()).toEqual({ path: explicit, version: '2.1.322', source: 'env' });
  });

  test('an explicit path that does not exist is an error, not a fall-through', () => {
    executable(join(root, 'bin'), '2.1.400');
    const missing = join(root, 'nowhere', 'claude');
    const result = resolveClaudeExecutable(
      inputs({ env: { CLAUDE_BINARY_PATH: missing, PATH: join(root, 'bin') } }),
    );
    const error = result._unsafeUnwrapErr();
    expect(error).toEqual({ kind: 'missing', triedPath: missing });
    expect(describeClaudeExecutableError(error)).toContain(missing);
    expect(probes).toEqual([]);
  });

  test('nothing found', () => {
    const error = resolveClaudeExecutable(inputs())._unsafeUnwrapErr();
    expect(error).toEqual({ kind: 'missing' });
    expect(describeClaudeExecutableError(error)).toContain('not found');
  });

  test('the real path of a link is returned', () => {
    const real = executable(join(root, 'versions'), '2.1.400', '2.1.400');
    mkdirSync(join(root, 'bin'), { recursive: true });
    symlinkSync(real, join(root, 'bin', 'claude'));
    const result = resolveClaudeExecutable(inputs({ env: { PATH: join(root, 'bin') } }));
    expect(result._unsafeUnwrap().path).toBe(real);
  });
});

describe('the version probe', () => {
  test('an unchanged file is probed once', () => {
    const user = executable(join(root, 'bin'), '2.1.400');
    const args = inputs({ env: { PATH: join(root, 'bin') } });
    resolveClaudeExecutable(args);
    resolveClaudeExecutable(args);
    expect(probes).toEqual([user]);
  });

  test('a replaced file is probed again', () => {
    const user = executable(join(root, 'bin'), '2.1.400');
    const args = inputs({ env: { PATH: join(root, 'bin') } });
    expect(resolveClaudeExecutable(args)._unsafeUnwrap().version).toBe('2.1.400');
    writeFileSync(user, '2.1.4010\n');
    expect(resolveClaudeExecutable(args)._unsafeUnwrap().version).toBe('2.1.4010');
    expect(probes).toEqual([user, user]);
  });

  test('a probe that fails yields a null version', () => {
    executable(join(root, 'bin'), null);
    const result = resolveClaudeExecutable(inputs({ env: { PATH: join(root, 'bin') } }));
    expect(result._unsafeUnwrap().version).toBeNull();
  });

  test('the default probe runs the executable', () => {
    const dir = join(root, 'bin');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'claude'), '#!/bin/sh\necho "2.1.345 (Claude Code)"\n');
    chmodSync(join(dir, 'claude'), 0o755);
    const result = resolveClaudeExecutable(inputs({ env: { PATH: dir }, probeVersion: undefined }));
    expect(result._unsafeUnwrap().version).toBe('2.1.345');
  });
});

describe('the supported minimum', () => {
  test("the user's install is too old and funny's is not", () => {
    const user = executable(join(root, 'bin'), '2.1.100');
    const funny = executable(funnyBin(), '2.1.322');
    const result = resolveClaudeExecutable(inputs({ env: { PATH: join(root, 'bin') } }));
    expect(result._unsafeUnwrap()).toEqual({
      path: funny,
      version: '2.1.322',
      source: 'funny',
      skipped: { path: user, version: '2.1.100', source: 'user' },
    });
  });

  test('no install meets the minimum: the first one found is used', () => {
    const user = executable(join(root, 'bin'), '2.1.100');
    executable(funnyBin(), '2.1.200');
    const found = resolveClaudeExecutable(
      inputs({ env: { PATH: join(root, 'bin') } }),
    )._unsafeUnwrap();
    expect(found).toEqual({ path: user, version: '2.1.100', source: 'user' });
    expect(isClaudeExecutableOld(found, MIN)).toBe(true);
  });

  test('an explicit old path is still used', () => {
    const explicit = executable(join(root, 'pinned'), '2.1.100');
    executable(funnyBin(), '2.1.400');
    const found = resolveClaudeExecutable(
      inputs({ env: { CLAUDE_BINARY_PATH: explicit, PATH: '' } }),
    )._unsafeUnwrap();
    expect(found).toEqual({ path: explicit, version: '2.1.100', source: 'env' });
  });

  test('an unknown version is not old', () => {
    expect(isClaudeExecutableOld({ version: null }, MIN)).toBe(false);
  });
});

describe('observing the resolved executable', () => {
  test('reports the first result and each change, not each resolution', () => {
    const seen: ClaudeExecutable[] = [];
    observeClaudeExecutable((e) => seen.push(e));
    const user = executable(join(root, 'bin'), '2.1.400');
    const args = inputs({ env: { PATH: join(root, 'bin') } });
    resolveClaudeExecutable(args);
    resolveClaudeExecutable(args);
    expect(seen).toHaveLength(1);
    // A status read clears the probe cache; the same executable is not reported again.
    resetClaudeExecutableCache();
    resolveClaudeExecutable(args);
    expect(seen).toHaveLength(1);
    writeFileSync(user, '2.1.4010\n');
    resolveClaudeExecutable(args);
    expect(seen.map((e) => e.version)).toEqual(['2.1.400', '2.1.4010']);
  });
});

describe('whether a Claude start runs', () => {
  const found = (version: string | null) =>
    ok<ClaudeExecutable, ClaudeExecutableError>({ path: '/tools/claude', version, source: 'user' });
  const MODELS = {
    old: { id: 'claude-old', label: 'Old', contextWindow: 1, i18nKey: 'old' },
    'new-one': {
      id: 'claude-new-1',
      label: 'New',
      contextWindow: 1,
      i18nKey: 'new',
      minClaudeCode: '2.2.0',
    },
  };

  test('no executable: the start fails as missing, naming an explicit path', () => {
    const error = claudeExecutableForStart(
      { model: 'opus' },
      err({ kind: 'missing', triedPath: '/nowhere/claude' }),
    )._unsafeUnwrapErr();
    expect(error).toBeInstanceOf(ClaudeCodeStartError);
    expect(error.kind).toBe('claude-code-missing');
    expect(error.message).toContain('/nowhere/claude');
    expect(claudeCodeRefusalOf(error)).toBe('claude-code-missing');
    expect(claudeCodeRefusalOf(new Error('other'))).toBeNull();
  });

  test('a model that needs a newer Claude Code is refused with both versions', () => {
    for (const model of ['new-one', 'claude-new-1']) {
      const error = claudeExecutableForStart(
        { model },
        found('2.1.400'),
        MIN,
        MODELS,
      )._unsafeUnwrapErr();
      expect(error.kind).toBe('claude-code-too-old-for-model');
      expect(error.message).toContain(model);
      expect(error.message).toContain('2.2.0');
      expect(error.message).toContain('2.1.400');
    }
  });

  test('a version at the model minimum, a model with no minimum and an unknown model run', () => {
    expect(claudeExecutableForStart({ model: 'new-one' }, found('2.2.0'), MIN, MODELS).isOk()).toBe(
      true,
    );
    expect(claudeExecutableForStart({ model: 'old' }, found('2.1.400'), MIN, MODELS).isOk()).toBe(
      true,
    );
    expect(
      claudeExecutableForStart({ model: 'custom' }, found('2.1.400'), MIN, MODELS).isOk(),
    ).toBe(true);
  });

  test('an unreadable version runs every model', () => {
    expect(claudeExecutableForStart({ model: 'new-one' }, found(null), MIN, MODELS).isOk()).toBe(
      true,
    );
  });

  test('a read-only start below the minimum is refused with both versions', () => {
    const error = claudeExecutableForStart(
      { model: 'old', readOnly: true },
      found('2.1.100'),
      MIN,
      MODELS,
    )._unsafeUnwrapErr();
    expect(error.kind).toBe('claude-code-too-old-for-read-only');
    expect(error.message).toContain('2.1.100');
    expect(error.message).toContain(MIN);
  });

  test('a read-only start on an unreadable version is refused', () => {
    const error = claudeExecutableForStart(
      { readOnly: true },
      found(null),
      MIN,
      MODELS,
    )._unsafeUnwrapErr();
    expect(error.kind).toBe('claude-code-too-old-for-read-only');
    expect(error.message).toContain('could not be read');
  });

  test('an ordinary start on the same old executable runs', () => {
    expect(claudeExecutableForStart({ model: 'old' }, found('2.1.100'), MIN, MODELS).isOk()).toBe(
      true,
    );
    expect(claudeExecutableForStart({ model: 'old' }, found(null), MIN, MODELS).isOk()).toBe(true);
  });

  test('a read-only start at the minimum runs', () => {
    expect(
      claudeExecutableForStart({ model: 'old', readOnly: true }, found(MIN), MIN, MODELS).isOk(),
    ).toBe(true);
  });
});

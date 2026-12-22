import { describe, test, expect, vi, beforeEach, afterEach, mock } from 'bun:test';

import * as realClaudeExecutable from '@funny/core/agents/claude-executable';
import { stubEnv, unstubAllEnvs } from '@funny/test-kit';
import { err, ok } from 'neverthrow';

const mocks = (() => ({ codex: vi.fn(), claude: vi.fn() }))();

// The one resolver decides Claude's availability; each test says what it finds.
mock.module('@funny/core/agents/claude-executable', () => ({
  ...realClaudeExecutable,
  resolveClaudeExecutable: mocks.claude,
}));

mock.module('@openai/codex-sdk', () => ({ Codex: mocks.codex }));

import {
  getAvailableProviders,
  resetProviderCache,
  resolveProviderAvailability,
  type ProviderSpawnRef,
} from '../../utils/provider-detection.js';

beforeEach(() => {
  resetProviderCache();
  mocks.codex.mockReset();
  mocks.codex.mockImplementation(function () {});
  mocks.claude.mockReset();
  mocks.claude.mockReturnValue(ok({ path: '/tools/claude', version: '9.9.9', source: 'user' }));
  stubEnv('CODEX_BINARY_PATH', '');
  stubEnv('CODEX_BIN', '');
});
afterEach(() => unstubAllEnvs());

describe('provider-detection', () => {
  test('requires the native CLI even when the SDK imports successfully', async () => {
    mocks.codex.mockImplementation(function () {
      throw new Error('Unable to locate Codex CLI binaries');
    });
    expect((await getAvailableProviders()).get('codex')).toMatchObject({
      available: false,
      sdkAvailable: true,
      cliAvailable: false,
      error: expect.stringContaining('Codex CLI not found'),
    });
    expect(await resolveProviderAvailability([])).not.toContain('codex');
  });

  test('reports Codex available when its SDK resolves the CLI', async () => {
    expect((await getAvailableProviders()).get('codex')).toMatchObject({
      available: true,
      sdkAvailable: true,
      cliAvailable: true,
    });
  });

  test('rejects a missing explicit CLI override', async () => {
    stubEnv('CODEX_BINARY_PATH', '/nonexistent/funny-test/codex');
    expect((await getAvailableProviders()).get('codex')?.available).toBe(false);
    expect(mocks.codex).not.toHaveBeenCalled();
  });

  test('passes an executable override to the SDK', async () => {
    stubEnv('CODEX_BINARY_PATH', process.execPath);
    expect((await getAvailableProviders()).get('codex')?.available).toBe(true);
    expect(mocks.codex).toHaveBeenCalledWith({ codexPathOverride: process.execPath });
  });

  test('Claude is available with the executable the resolver found', async () => {
    expect((await getAvailableProviders()).get('claude')).toEqual({
      available: true,
      sdkAvailable: true,
      cliAvailable: true,
      cliPath: '/tools/claude',
      cliVersion: '9.9.9',
      source: 'user',
      warning: undefined,
      outdated: false,
      droppedModels: [],
    });
  });

  test('sees a Claude Code that updated itself without a runner restart', async () => {
    mocks.claude.mockReturnValue(ok({ path: '/tools/claude', version: '0.0.1', source: 'user' }));
    const before = (await getAvailableProviders()).get('claude');
    expect(before?.cliVersion).toBe('0.0.1');
    expect(before?.droppedModels?.length).toBeGreaterThan(0);

    // Same runner process, no resetProviderCache(): `claude update` swapped the binary.
    mocks.claude.mockReturnValue(ok({ path: '/tools/claude', version: '9.9.9', source: 'user' }));
    const after = (await getAvailableProviders()).get('claude');
    expect(after?.cliVersion).toBe('9.9.9');
    expect(after?.droppedModels).toEqual([]);
  });

  test('Claude is unavailable without an executable, whatever the SDK import says', async () => {
    mocks.claude.mockReturnValue(err({ kind: 'missing' }));
    expect((await getAvailableProviders()).get('claude')).toMatchObject({
      available: false,
      cliAvailable: false,
      error: expect.stringContaining('Claude Code was not found'),
    });
    expect(await resolveProviderAvailability([])).not.toContain('claude');
  });

  test('a missing explicit path is named in the error', async () => {
    mocks.claude.mockReturnValue(err({ kind: 'missing', triedPath: '/nowhere/claude' }));
    expect((await getAvailableProviders()).get('claude')?.error).toContain('/nowhere/claude');
  });

  test('an old Claude Code stays available, with a warning', async () => {
    mocks.claude.mockReturnValue(ok({ path: '/tools/claude', version: '1.0.0', source: 'env' }));
    const claude = (await getAvailableProviders()).get('claude');
    expect(claude?.available).toBe(true);
    expect(claude?.warning).toContain('1.0.0');
    expect(claude?.warning).toContain('read-only threads will not start');
    expect(claude?.outdated).toBe(true);
  });

  test("the warning says when funny passed over the user's own install", async () => {
    mocks.claude.mockReturnValue(
      ok({
        path: '/data/provider-tools/claude',
        version: '9.9.9',
        source: 'funny',
        skipped: { path: '/usr/bin/claude', version: '1.0.0', source: 'user' },
      }),
    );
    const claude = (await getAvailableProviders()).get('claude');
    expect(claude?.source).toBe('funny');
    expect(claude?.warning).toContain('/usr/bin/claude');
    expect(claude?.warning).toContain('funny uses its own install');
  });

  test('getAvailableProviders returns a Map', async () => {
    const providers = await getAvailableProviders();
    expect(providers).toBeInstanceOf(Map);
  });

  test('getAvailableProviders includes claude and codex', async () => {
    const providers = await getAvailableProviders();
    expect(providers.has('claude')).toBe(true);
    expect(providers.has('codex')).toBe(true);
  });

  test('each provider has expected shape', async () => {
    const providers = await getAvailableProviders();
    for (const [, info] of providers) {
      expect(typeof info.available).toBe('boolean');
      expect(typeof info.sdkAvailable).toBe('boolean');
      expect(typeof info.cliAvailable).toBe('boolean');
    }
  });

  test('Codex is detected once', async () => {
    await getAvailableProviders();
    await getAvailableProviders();
    expect(mocks.codex).toHaveBeenCalledTimes(1);
  });

  test('resetProviderCache detects Codex again', async () => {
    await getAvailableProviders();
    resetProviderCache();
    await getAvailableProviders();
    expect(mocks.codex).toHaveBeenCalledTimes(2);
  });
});

describe('resolveProviderAvailability (model-picker-availability §1)', () => {
  const ref = (id: string, command: string, extra: Partial<ProviderSpawnRef['spawn']> = {}) =>
    ({ id, spawn: { command, args: [], binEnvVars: [], ...extra } }) satisfies ProviderSpawnRef;

  // The mocked SDK resolves Codex alongside the other available backends.
  const ALWAYS = ['claude', 'codex', 'pi', 'deepagent', 'llm-api'];

  test('only providers whose resolved command is on PATH are available', async () => {
    const refs = [ref('gemini', 'gemini')];
    const out = await resolveProviderAvailability(refs, {
      commandExists: () => false,
      env: {},
    });
    expect(out).toEqual(expect.arrayContaining(ALWAYS));
    expect(out).not.toContain('gemini');
  });

  test('a standalone executable does not offer deepagent, which it does not ship', async () => {
    const out = await resolveProviderAvailability([], {
      commandExists: () => false,
      env: {},
      standalone: true,
    });
    expect(out).toEqual(expect.arrayContaining(['claude', 'codex', 'pi', 'llm-api']));
    expect(out).not.toContain('deepagent');
  });

  test('installing another binary makes that provider available too', async () => {
    const refs = [ref('gemini', 'gemini')];
    const out = await resolveProviderAvailability(refs, {
      commandExists: (c) => c === 'gemini',
      env: {},
    });
    expect(out).toEqual(expect.arrayContaining(['codex', 'gemini']));
  });

  test('an env-var binary override is honored (resolveSpawnCommand precedence)', async () => {
    const refs = [ref('gemini', 'gemini', { binEnvVars: ['GEMINI_BIN'] })];
    const out = await resolveProviderAvailability(refs, {
      commandExists: (c) => c === '/custom/gemini',
      env: { GEMINI_BIN: '/custom/gemini' },
    });
    expect(out).toContain('gemini');
  });

  test('the npx fallback counts as available when opted in', async () => {
    const refs = [
      ref('cursor', 'cursor-agent', { npxSpec: { useEnvVar: 'USE_NPX', pkg: ['-y', 'x'] } }),
    ];
    const out = await resolveProviderAvailability(refs, {
      commandExists: (c) => c === 'npx', // cursor-agent NOT installed, npx is
      env: { USE_NPX: '1' },
    });
    expect(out).toContain('cursor');
  });

  test('an active provider whose command is missing is absent', async () => {
    const refs = [ref('opencode', 'opencode')];
    const out = await resolveProviderAvailability(refs, {
      commandExists: () => false,
      env: {},
    });
    expect(out).not.toContain('opencode');
    expect(out).toEqual(expect.arrayContaining(ALWAYS)); // always-on still present
  });
});

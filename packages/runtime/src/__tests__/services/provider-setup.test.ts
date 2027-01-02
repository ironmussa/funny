import { afterEach, beforeEach, describe, expect, it, vi, mock } from 'bun:test';
import { EventEmitter } from 'events';
import { homedir } from 'os';
import { join, resolve } from 'path';

import { stubEnv, stubGlobal, unstubAllEnvs, unstubAllGlobals } from '@funny/test-kit';
import { err, ok } from 'neverthrow';

import type { ProviderAuthState } from '../../services/provider-setup.js';

const mocks = (() => ({
  piModels: vi.fn(),
  spawn: vi.fn(),
  mkdir: vi.fn(),
  which: vi.fn(),
  bundled: vi.fn(),
  exists: vi.fn(),
  claude: vi.fn(),
  providers: vi.fn(),
  resetProviders: vi.fn(),
}))();
mock.module('@funny/core/agents', () => ({ discoverPiModels: mocks.piModels }));
mock.module('child_process', () => ({ spawn: mocks.spawn }));
mock.module('fs', () => ({ existsSync: mocks.exists, mkdirSync: mocks.mkdir }));
mock.module('../../utils/codex-binary.js', () => ({ bundledCodexBinary: mocks.bundled }));
mock.module('../../lib/data-dir.js', () => ({ DATA_DIR: '/tmp/provider-setup-test' }));
mock.module('@funny/core/agents/claude-executable', () => ({
  resetClaudeExecutableCache: vi.fn(),
  resolveClaudeExecutable: mocks.claude,
}));
mock.module('../../utils/provider-detection.js', () => ({
  resetProviderCache: mocks.resetProviders,
  getAvailableProviders: mocks.providers,
}));

// vitest's resetModules gave each test a fresh provider-setup (its install state
// is module-level). bun has no resetModules: a new query string loads a new
// instance, which still sees the mocked dependencies.
let instance = 0;
function loadProviderSetup(): Promise<typeof import('../../services/provider-setup.js')> {
  return import(`../../services/provider-setup.js?fresh=${++instance}`);
}

// The runner builds these with path.join, so they use the platform's separator.
const installRoot = join('/tmp/provider-setup-test', 'provider-tools');
const binDir = join(installRoot, 'node_modules', '.bin');

/** The resolver finds this Claude Code, and the provider status reports it. */
function claudeAt(path: string, over: Record<string, unknown> = {}): void {
  mocks.claude.mockReturnValue(ok({ path, version: '9.9.9', source: 'user' }));
  mocks.providers.mockResolvedValue(
    new Map([
      [
        'claude',
        {
          available: true,
          sdkAvailable: true,
          cliAvailable: true,
          cliPath: path,
          cliVersion: '9.9.9',
          source: 'user',
          droppedModels: [],
          ...over,
        },
      ],
    ]),
  );
}

describe('provider setup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mkdir.mockReset();
    mocks.bundled.mockReturnValue(null);
    mocks.exists.mockReturnValue(false);
    stubEnv('CODEX_BINARY_PATH', '');
    stubEnv('CODEX_BIN', '');
    mocks.which.mockReturnValue(null);
    mocks.claude.mockReturnValue(err({ kind: 'missing' }));
    mocks.providers.mockResolvedValue(
      new Map([
        [
          'claude',
          { available: false, sdkAvailable: true, cliAvailable: false, error: 'not found' },
        ],
      ]),
    );
    if (typeof Bun !== 'undefined') {
      vi.spyOn(Bun, 'which').mockImplementation(mocks.which);
    } else {
      stubGlobal('Bun', { which: mocks.which });
    }
    stubEnv('PATH', process.env.PATH);
    stubEnv('CURSOR_BINARY_PATH', '');
    for (const key of [
      'ANTHROPIC_API_KEY',
      'CLAUDE_CODE_OAUTH_TOKEN',
      'ANTHROPIC_AUTH_TOKEN',
      'OPENAI_API_KEY',
      'CODEX_API_KEY',
    ])
      stubEnv(key, '');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    unstubAllGlobals();
    unstubAllEnvs();
  });

  it('distinguishes integrated providers, missing binaries, and manual setup', async () => {
    const { providerSetupStatus } = await loadProviderSetup();
    // Claude is never `bundled`: the SDK imports, but its executable is what runs.
    expect(await providerSetupStatus('claude')).toMatchObject({
      state: 'missing',
      installable: true,
      error: 'not found',
    });
    expect((await providerSetupStatus('opencode')).state).toBe('missing');
    expect((await providerSetupStatus('custom')).installable).toBe(false);
  });

  it('reports the Claude Code in use: path, version, source, warning and dropped models', async () => {
    claudeAt('/tools/claude', {
      warning: 'Claude Code 9.9.9 is older than funny supports',
      droppedModels: [{ model: 'opus-5.5', needs: '10.0.0' }],
    });
    const { providerSetupStatus } = await loadProviderSetup();
    expect(await providerSetupStatus('claude', true)).toMatchObject({
      state: 'installed',
      path: '/tools/claude',
      version: '9.9.9',
      source: 'user',
      warning: 'Claude Code 9.9.9 is older than funny supports',
      droppedModels: [{ model: 'opus-5.5', needs: '10.0.0' }],
    });
  });

  it('turns available after the install without a restart, and updates an existing copy', async () => {
    const child = new EventEmitter();
    mocks.spawn.mockReturnValue(child);
    const { startProviderInstall, providerSetupStatus } = await loadProviderSetup();
    expect((await providerSetupStatus('claude')).state).toBe('missing');
    expect(startProviderInstall('claude')).toBe(true);
    // `@latest`: installing again brings funny's own copy up to date.
    expect(mocks.spawn.mock.calls[0][1].at(-1)).toBe('@anthropic-ai/claude-code@latest');
    expect((await providerSetupStatus('claude')).state).toBe('installing');
    claudeAt(join(binDir, 'claude'), { source: 'funny' });
    child.emit('close', 0);
    expect(await providerSetupStatus('claude', true)).toMatchObject({
      state: 'installed',
      path: join(binDir, 'claude'),
      source: 'funny',
    });
  });

  it('detects the providers again on every read, so the details match the executable found', async () => {
    const { providerSetupStatus } = await loadProviderSetup();
    // The detection the status reads is the one made after the cache was dropped.
    let detected = 0;
    mocks.resetProviders.mockClear();
    mocks.resetProviders.mockImplementation(() => (detected += 1));
    mocks.providers.mockImplementation(async () => {
      expect(detected).toBeGreaterThan(0);
      return new Map([
        ['claude', { available: false, sdkAvailable: true, cliAvailable: false, error: 'gone' }],
      ]);
    });
    const status = await providerSetupStatus('claude', true);
    expect(status).toMatchObject({ state: 'missing', error: 'gone' });
    expect(status.path).toBeUndefined();
    expect(mocks.resetProviders).toHaveBeenCalledTimes(1);
    mocks.resetProviders.mockReset();
  });

  it('says installed only after the install was reported, even when the report fails', async () => {
    for (const report of [() => Promise.resolve(), () => Promise.reject(new Error('offline'))]) {
      const child = new EventEmitter();
      mocks.spawn.mockReturnValue(child);
      const { startProviderInstall, providerSetupStatus } = await loadProviderSetup();
      let settle = () => {};
      const reported = vi.fn(
        () =>
          new Promise<void>((resolve, reject) => (settle = () => report().then(resolve, reject))),
      );
      expect(startProviderInstall('claude', reported)).toBe(true);
      claudeAt(join(binDir, 'claude'), { source: 'funny' });
      child.emit('close', 0);
      expect(reported).toHaveBeenCalledTimes(1);
      expect((await providerSetupStatus('claude', true)).state).toBe('installing');
      settle();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect((await providerSetupStatus('claude', true)).state).toBe('installed');
    }
  });

  it('reports nothing when the install fails', async () => {
    const child = new EventEmitter();
    mocks.spawn.mockReturnValue(child);
    const { startProviderInstall } = await loadProviderSetup();
    const reported = vi.fn(async () => {});
    expect(startProviderInstall('claude', reported)).toBe(true);
    child.emit('close', 1);
    expect(reported).not.toHaveBeenCalled();
  });

  it('offers an update for an old Claude Code, but never over an explicit path', async () => {
    const { providerSetupStatus } = await loadProviderSetup();
    claudeAt('/usr/bin/claude', { outdated: true });
    expect((await providerSetupStatus('claude', true)).updateOffered).toBe(true);
    claudeAt('/pinned/claude', { outdated: true, source: 'env' });
    expect((await providerSetupStatus('claude', true)).updateOffered).toBe(false);
    claudeAt('/usr/bin/claude');
    expect((await providerSetupStatus('claude', true)).updateOffered).toBe(false);
  });

  it('offers a login but no install for Antigravity, which has no npm package', async () => {
    stubEnv('AGY_BINARY_PATH', '');
    stubEnv('ACP_ANTIGRAVITY_BIN', '');
    const { providerSetupStatus, startProviderInstall } = await loadProviderSetup();
    expect(await providerSetupStatus('antigravity')).toMatchObject({
      state: 'missing',
      installable: false,
    });
    expect(startProviderInstall('antigravity')).toBe(false);
    expect(mocks.spawn).not.toHaveBeenCalled();

    mocks.which.mockReturnValue('/home/u/.local/bin/agy');
    const installed = await providerSetupStatus('antigravity');
    expect(installed.state).toBe('installed');
    expect(installed.login).toBe('agy acp --login');
    expect(installed.loginCommand).toContain("'/home/u/.local/bin/agy' 'acp' '--login'");
  });

  it('signs Grok in with a device code, from the binary the override names', async () => {
    stubEnv('GROK_BINARY_PATH', '/opt/grok');
    mocks.which.mockReturnValue('/opt/grok');
    const { providerSetupStatus } = await loadProviderSetup();
    const status = await providerSetupStatus('grok');
    expect(status.login).toBe('grok login --device-auth');
    expect(status.loginCommand).toContain("'/opt/grok' 'login' '--device-auth'");
  });

  // The dialog ignored the override that opencode's threads start with.
  it('finds opencode at the executable its override names', async () => {
    stubEnv('OPENCODE_BIN', '/opt/opencode');
    const { providerBinary } = await loadProviderSetup();
    providerBinary('opencode');
    expect(mocks.which).toHaveBeenLastCalledWith('/opt/opencode', { PATH: process.env.PATH });
  });

  it('uses the bundled Codex CLI and preserves explicit overrides', async () => {
    mocks.bundled.mockReturnValue('/sdk/bin/codex.js');
    const { activateProviderTools } = await loadProviderSetup();
    activateProviderTools();
    expect(process.env.CODEX_BINARY_PATH).toBe('/sdk/bin/codex.js');
    stubEnv('CODEX_BINARY_PATH', '/custom/codex');
    activateProviderTools();
    expect(process.env.CODEX_BINARY_PATH).toBe('/custom/codex');
  });

  it('checks and logs in to the selected Claude profile instead of the inherited profile', async () => {
    stubEnv('CLAUDE_CONFIG_DIR', '/default/claude');
    claudeAt('/tools/claude');
    mocks.spawn.mockImplementation(() => {
      const child = new EventEmitter();
      queueMicrotask(() => child.emit('close', 1));
      return child;
    });
    const { providerSetupStatus } = await loadProviderSetup();
    const status = await providerSetupStatus('claude', false, {
      claudeConfigDir: '~/.claude-goliiive',
    });
    const configDir = join(homedir(), '.claude-goliiive');
    expect(status.auth).toBe('required');
    expect(mocks.spawn).toHaveBeenCalledWith(
      '/tools/claude',
      ['auth', 'status'],
      expect.objectContaining({
        env: expect.objectContaining({ CLAUDE_CONFIG_DIR: configDir }),
      }),
    );
    expect(status.loginCommand).toContain(`CLAUDE_CONFIG_DIR='${configDir}'`);
    expect(status.loginCommand).toContain("'/tools/claude' 'auth' 'login'");
    expect(process.env.CLAUDE_CONFIG_DIR).toBe('/default/claude');
  });

  it('quotes profile paths in the login shell command', async () => {
    claudeAt('/tools/claude');
    const { providerSetupStatus } = await loadProviderSetup();
    const status = await providerSetupStatus('claude', true, {
      claudeConfigDir: "/profiles/team's $(touch unwanted)",
    });
    const escaped = process.platform === 'win32' ? "''" : "'\"'\"'";
    const configDir = resolve("/profiles/team's $(touch unwanted)").replaceAll("'", escaped);
    expect(status.loginCommand).toContain(`CLAUDE_CONFIG_DIR='${configDir}'`);
  });

  it('preserves default auth and does not apply Claude profiles to other providers', async () => {
    stubEnv('CLAUDE_CONFIG_DIR', '/default/claude');
    mocks.which.mockReturnValue('/tools/provider');
    claudeAt('/tools/provider');
    mocks.spawn.mockImplementation(() => {
      const child = new EventEmitter();
      queueMicrotask(() => child.emit('close', 0));
      return child;
    });
    const { providerSetupStatus } = await loadProviderSetup();
    for (const provider of ['claude', 'codex']) {
      const status = await providerSetupStatus(
        provider,
        false,
        provider === 'codex' ? { claudeConfigDir: '/other/profile' } : {},
      );
      expect(status.auth).toBe('connected');
      expect(status.loginCommand).not.toContain('CLAUDE_CONFIG_DIR');
      expect(mocks.spawn).toHaveBeenLastCalledWith(
        '/tools/provider',
        provider === 'claude' ? ['auth', 'status'] : ['login', 'status'],
        expect.objectContaining({
          env: expect.objectContaining({ CLAUDE_CONFIG_DIR: '/default/claude' }),
        }),
      );
    }
  });

  it('prefers a persistent Codex installation over the bundled CLI', async () => {
    mocks.exists.mockReturnValue(true);
    mocks.bundled.mockReturnValue('/sdk/bin/codex.js');
    const { activateProviderTools } = await loadProviderSetup();
    activateProviderTools();
    expect(process.env.CODEX_BINARY_PATH).toBe(join(binDir, 'codex'));
  });

  it('requires Pi setup without credentials and provides login instructions after installation', async () => {
    mocks.piModels.mockResolvedValue({ ok: false, reason: 'auth_required' });
    const { providerSetupStatus } = await loadProviderSetup();
    expect(await providerSetupStatus('pi')).toMatchObject({
      state: 'bundled',
      auth: 'required',
      installable: true,
    });
    mocks.which.mockReturnValue('/tools/pi');
    const installed = await providerSetupStatus('pi');
    expect(installed.state).toBe('installed');
    expect(installed.loginCommand).toContain('/login');
    expect(installed.loginCommand).toContain("'/tools/pi'");
    mocks.piModels.mockResolvedValue({ ok: true, models: [{ modelId: 'provider/model' }] });
    expect((await providerSetupStatus('pi')).auth).toBe('configured');
  });

  it('rejects arbitrary commands and serializes installations, allowing retry after failure', async () => {
    const child = new EventEmitter();
    mocks.spawn.mockReturnValue(child);
    const { startProviderInstall, providerSetupStatus } = await loadProviderSetup();
    expect(startProviderInstall('claude; echo unsafe')).toBe(false);
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(startProviderInstall('opencode')).toBe(true);
    expect(startProviderInstall('codex')).toBe(false);
    expect(mocks.spawn.mock.calls[0][1]).toContain('opencode-ai@latest');
    expect(mocks.spawn.mock.calls[0][2].shell).toBe(false);
    child.emit('close', 1);
    expect((await providerSetupStatus('opencode')).state).toBe('failed');
    expect(startProviderInstall('opencode')).toBe(true);
    child.emit('error', new Error('npm missing'));
    child.emit('close', -1);
    expect((await providerSetupStatus('opencode')).error).toContain('npm');
  });

  it('verifies the binary after npm succeeds', async () => {
    const child = new EventEmitter();
    mocks.spawn.mockReturnValue(child);
    const { startProviderInstall, providerSetupStatus } = await loadProviderSetup();
    stubEnv('PATH', process.env.PATH);
    startProviderInstall('opencode');
    child.emit('close', 0);
    expect((await providerSetupStatus('opencode')).state).toBe('failed');
    startProviderInstall('opencode');
    mocks.which.mockReturnValue('/tmp/opencode');
    child.emit('close', 0);
    expect((await providerSetupStatus('opencode')).state).toBe('installed');
  });
  it('runs the allowlisted package postinstall with Bun, including after a failed install', async () => {
    stubGlobal('process', {
      ...process,
      versions: { ...process.versions, bun: '1.4.0' },
    });
    const child = new EventEmitter();
    mocks.spawn.mockReturnValue(child);
    const { startProviderInstall } = await loadProviderSetup();
    expect(startProviderInstall('claude')).toBe(true);
    expect(mocks.spawn).toHaveBeenLastCalledWith(
      process.execPath,
      ['add', '--cwd', installRoot, '--trust', '@anthropic-ai/claude-code@latest'],
      expect.objectContaining({ shell: false }),
    );
    child.emit('close', 1);
    expect(startProviderInstall('claude')).toBe(true);
    expect(mocks.spawn.mock.calls[1][1]).toContain('--trust');
  });
  it('finds newly installed tools using the updated PATH instead of the startup PATH', async () => {
    const child = new EventEmitter();
    mocks.spawn.mockReturnValue(child);
    const { startProviderInstall, providerSetupStatus } = await loadProviderSetup();
    expect(startProviderInstall('opencode')).toBe(true);
    mocks.which.mockImplementation((command, options) =>
      command === 'opencode' && options?.PATH?.startsWith(binDir) ? join(binDir, 'opencode') : null,
    );
    child.emit('close', 0);
    expect((await providerSetupStatus('opencode')).state).toBe('installed');
    expect(mocks.which).toHaveBeenCalledWith('cursor-agent', { PATH: process.env.PATH });
  });
  it('reports directory errors and allows a subsequent retry', async () => {
    mocks.mkdir.mockImplementationOnce(() => {
      throw new Error('permission denied');
    });
    mocks.spawn.mockReturnValue(new EventEmitter());
    const { startProviderInstall, providerSetupStatus } = await loadProviderSetup();
    expect(startProviderInstall('opencode')).toBe(true);
    expect((await providerSetupStatus('opencode')).state).toBe('failed');
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(startProviderInstall('opencode')).toBe(true);
    expect((await providerSetupStatus('opencode')).state).toBe('installing');
  });
});

describe('provider authentication', () => {
  afterEach(() => unstubAllEnvs());
  it.each<[number | null, ProviderAuthState]>([
    [0, 'connected'],
    [1, 'required'],
    [2, 'unknown'],
    [null, 'unknown'],
  ])('maps status exit %s to %s', async (code, state) => {
    stubEnv('OPENAI_API_KEY', '');
    stubEnv('CODEX_API_KEY', '');
    const child = new EventEmitter();
    mocks.spawn.mockReturnValue(child);
    const { checkProviderAuth } = await loadProviderSetup();
    const result = checkProviderAuth('codex', '/tools/codex');
    child.emit('close', code);
    expect(await result).toBe(state);
    expect(mocks.spawn).toHaveBeenLastCalledWith(
      '/tools/codex',
      ['login', 'status'],
      expect.objectContaining({ shell: false, timeout: 10000 }),
    );
  });
  it('accepts a configured key without launching a login check', async () => {
    mocks.spawn.mockClear();
    const { checkProviderAuth } = await loadProviderSetup();
    expect(await checkProviderAuth('claude', '/tools/claude', true)).toBe('configured');
    expect(mocks.spawn).not.toHaveBeenCalled();
  });
});

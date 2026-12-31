/**
 * The options a Claude start gives to `query()`: which limits hold the agent,
 * and which one wins when two are asked for. Each case goes through
 * `runProcess`, since a limit computed right and never handed to the SDK holds
 * nothing (#885).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Options } from '@anthropic-ai/claude-agent-sdk';

import { SDKClaudeProcess } from '../agents/sdk-claude.js';
import type { ClaudeProcessOptions } from '../agents/types.js';

let captured: Options | undefined;

mock.module('@anthropic-ai/claude-agent-sdk', () => ({
  query: ({ options }: { options: Options }) => {
    captured = options;
    const messages = (async function* () {})();
    return Object.assign(messages, { close: () => {}, accountInfo: async () => ({}) });
  },
}));

const cwd = process.cwd();
const FAST = { fastMode: true, fastModePerSessionOptIn: true };
const NETWORK = { allow: ['registry.npmjs.org'] };

/** The options `query()` receives for this start. */
async function optionsOf(options: Partial<ClaudeProcessOptions>): Promise<Options> {
  captured = undefined;
  await new SDKClaudeProcess({ prompt: 'hi', cwd, ...options })['runProcess']();
  if (!captured) throw new Error('query was not called');
  return captured;
}

const neverSpawned: NonNullable<ClaudeProcessOptions['spawnClaudeCodeProcess']> = () => {
  throw new Error('the mocked query spawns nothing');
};

function expectReadOnly(sdk: Options): void {
  expect(sdk.permissionMode).toBe('default');
  expect(sdk).not.toHaveProperty('allowDangerouslySkipPermissions');
  expect(sdk.settingSources).toEqual(['user']);
  expect(sdk.settings).toMatchObject({ disableAllHooks: true });
  expect(sdk.sandbox).toMatchObject({
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    network: { allowedDomains: [], strictAllowlist: true },
  });
  expect(sdk.sandbox?.filesystem?.denyWrite).toContain(cwd);
  expect(sdk.sandbox?.filesystem).not.toHaveProperty('allowWrite');
  expect(sdk.sandbox?.credentials?.envVars).toContainEqual({ name: 'GH_TOKEN', mode: 'deny' });
}

function expectNetworkPolicy(sdk: Options): void {
  expect(sdk.settingSources).toEqual(['user']);
  expect(sdk.settings).toMatchObject({ disableAllHooks: true });
  expect(sdk.strictMcpConfig).toBe(true);
  expect(sdk.sandbox).toMatchObject({
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    network: { allowedDomains: NETWORK.allow, strictAllowlist: true },
  });
  expect(sdk.sandbox?.filesystem?.allowWrite).toContain(cwd);
}

const savedBinary = process.env.CLAUDE_BINARY_PATH;
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'sdk-claude-options-'));
  // Asked only for its version, which a read-only start checks.
  writeFileSync(join(dir, 'claude'), '#!/bin/sh\necho "99.0.0 (Claude Code)"\n');
  chmodSync(join(dir, 'claude'), 0o755);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

beforeEach(() => {
  process.env.CLAUDE_BINARY_PATH = join(dir, 'claude');
});

afterEach(() => {
  if (savedBinary === undefined) delete process.env.CLAUDE_BINARY_PATH;
  else process.env.CLAUDE_BINARY_PATH = savedBinary;
});

describe('the options given to query()', () => {
  test('an ordinary start is held by none of the limits', async () => {
    const sdk = await optionsOf({});
    expect(sdk.settingSources).toEqual(['user', 'project']);
    for (const limit of [
      'sandbox',
      'settings',
      'strictMcpConfig',
      'permissionMode',
      'allowDangerouslySkipPermissions',
      'resume',
      'effort',
    ]) {
      expect(sdk).not.toHaveProperty(limit);
    }
  });

  test('read-only', async () => {
    const sdk = await optionsOf({ readOnly: true, permissionMode: 'bypassPermissions' });
    expectReadOnly(sdk);
    expect(sdk.settings).toEqual({ disableAllHooks: true });
  });

  test('read-only hides the paths and logins the start names', async () => {
    const sdk = await optionsOf({
      readOnly: true,
      readOnlyHiddenPaths: ['/srv/funny-data'],
      env: { CLAUDE_CONFIG_DIR: '/srv/claude' },
    });
    const hidden = sdk.sandbox?.credentials?.files?.map((file) => file.path);
    expect(hidden).toContain('/srv/funny-data');
    expect(hidden).toContain('/srv/claude/.credentials.json');
  });

  test('read-only with fast mode keeps the settings hooks off', async () => {
    const sdk = await optionsOf({ readOnly: true, fastMode: true });
    expectReadOnly(sdk);
    expect(sdk.settings).toEqual({ disableAllHooks: true, ...FAST });
  });

  test("read-only wins over the bypass of a caller's spawn function", async () => {
    const sdk = await optionsOf({ readOnly: true, spawnClaudeCodeProcess: neverSpawned });
    expectReadOnly(sdk);
    expect(sdk.spawnClaudeCodeProcess).toBe(neverSpawned);
  });

  test('read-only wins over a network policy', async () => {
    const sdk = await optionsOf({ readOnly: true, networkPolicy: NETWORK });
    expectReadOnly(sdk);
    expect(sdk.strictMcpConfig).toBe(true);
  });

  test('a network policy', async () => {
    const sdk = await optionsOf({ networkPolicy: NETWORK, permissionMode: 'acceptEdits' });
    expectNetworkPolicy(sdk);
    expect(sdk.permissionMode).toBe('acceptEdits');
    expect(sdk.settings).toEqual({ disableAllHooks: true });
  });

  test('a network policy with fast mode keeps the settings hooks off', async () => {
    const sdk = await optionsOf({ networkPolicy: NETWORK, fastMode: true });
    expectNetworkPolicy(sdk);
    expect(sdk.settings).toEqual({ disableAllHooks: true, ...FAST });
  });

  test("a restricting tool policy gets funny's MCP servers only", async () => {
    const mcpServers = { funny: {} };
    const sdk = await optionsOf({ toolPolicy: 'orchestrator', mcpServers });
    expect(sdk.strictMcpConfig).toBe(true);
    expect(sdk.mcpServers).toEqual(mcpServers);
    expect(await optionsOf({ toolPolicy: 'default' })).not.toHaveProperty('strictMcpConfig');
  });

  test('bypassPermissions', async () => {
    const sdk = await optionsOf({ permissionMode: 'bypassPermissions' });
    expect(sdk.permissionMode).toBe('bypassPermissions');
    expect(sdk.allowDangerouslySkipPermissions).toBe(true);
    const asking = await optionsOf({ permissionMode: 'plan' });
    expect(asking.permissionMode).toBe('plan');
    expect(asking).not.toHaveProperty('allowDangerouslySkipPermissions');
  });

  test("a caller's spawn function reaches the SDK unchanged, with the permission checks off", async () => {
    const sdk = await optionsOf({ spawnClaudeCodeProcess: neverSpawned, permissionMode: 'plan' });
    expect(sdk.spawnClaudeCodeProcess).toBe(neverSpawned);
    expect(sdk.permissionMode).toBe('bypassPermissions');
    expect(sdk.allowDangerouslySkipPermissions).toBe(true);
  });

  test('resume', async () => {
    expect((await optionsOf({ sessionId: 'session-1' })).resume).toBe('session-1');
  });

  test('an unknown effort becomes high, a known one is kept', async () => {
    expect((await optionsOf({ effort: 'extreme' })).effort).toBe('high');
    expect((await optionsOf({ effort: 'low' })).effort).toBe('low');
  });

  test('fast mode alone', async () => {
    expect((await optionsOf({ fastMode: true })).settings).toEqual(FAST);
  });
});

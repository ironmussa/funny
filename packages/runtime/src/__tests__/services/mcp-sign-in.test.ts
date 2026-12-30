/**
 * Signing in to an MCP server (openspec mcp-sign-in-for-every-agent, D6): what
 * is asked for, where the tokens go, and what stays out of files and logs. The
 * whole flow, against an authorization server on loopback.
 */
import { afterAll, beforeEach, describe, expect, mock, spyOn, test, vi } from 'bun:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const request = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ id: 'mc1' }));
mock.module('../../lib/ssrf-guard.js', () => ({ safeFetch: fetch, safeFetchUserUrl: fetch }));
mock.module('../../services/remote-data-channel.js', () => ({ sendRemoteData: request }));

import { log } from '../../lib/logger.js';
import { stopAgentMcpHttp } from '../../services/agent-mcp-http.js';
import { loadSignedInServers } from '../../services/agent-startup/signed-in-servers.js';
import { handleOAuthCallback, startOAuthFlow } from '../../services/mcp-oauth.js';
import type { RuntimeThreadRecord } from '../../services/server-interfaces.js';
import { startMcpSignInFixture } from '../helpers/mcp-sign-in-fixture.js';

const fixture = startMcpSignInFixture();
const configDir = await mkdtemp(join(tmpdir(), 'mcp-sign-in-'));
const configFile = join(configDir, '.claude.json');
const project = join(configDir, 'repo');

const spies = (['info', 'warn', 'error'] as const).map((level) => spyOn(log, level));

afterAll(async () => {
  fixture.stop();
  stopAgentMcpHttp();
  await rm(configDir, { recursive: true, force: true });
});

const server = (headers?: Record<string, string>) => ({
  type: 'http',
  url: fixture.mcpUrl,
  ...(headers && { headers }),
});

beforeEach(async () => {
  request.mockReset().mockResolvedValue({ id: 'mc1' });
  spies.forEach((spy) => spy.mockClear());
  const elsewhere = { type: 'http', url: 'https://other.test/mcp' };
  await writeFile(
    configFile,
    JSON.stringify({
      theme: 'dark',
      mcpServers: {
        linear: server({ authorization: 'Bearer old', 'X-Team': 'a' }),
        notes: { ...elsewhere, headers: { Authorization: 'Bearer mine' } },
      },
      projects: {
        [project]: {
          mcpServers: { linear: server({ Authorization: 'Bearer old', 'X-Org': 'b' }) },
        },
      },
    }),
  );
});

async function signIn(code = 'good-code') {
  const started = await startOAuthFlow('linear', fixture.mcpUrl, project, 'https://funny.test', {
    projectId: 'p1',
    claudeConfigDir: configDir,
  });
  return handleOAuthCallback(code, started._unsafeUnwrap().state);
}

describe('the sign-in', () => {
  test('asks for a refresh token and stores both with the server', async () => {
    expect(await signIn()).toEqual({ serverName: 'linear', success: true });
    expect(fixture.state.registrations.at(-1)).toMatchObject({
      grant_types: ['authorization_code', 'refresh_token'],
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith('data:save_mcp_connection', {
      projectId: 'p1',
      serverName: 'linear',
      serverUrl: fixture.mcpUrl,
      resource: fixture.mcpUrl,
      tokenEndpoint: fixture.tokenEndpoint,
      clientId: 'client-1',
      clientSecret: undefined,
      accessToken: fixture.state.accepted,
      refreshToken: fixture.state.refreshToken,
      expiresAt: expect.any(String),
      scope: 'read',
    });
  });

  test('takes only the old Authorization header of the project’s server off the configuration', async () => {
    await signIn();
    expect(JSON.parse(await readFile(configFile, 'utf8'))).toEqual({
      theme: 'dark',
      mcpServers: {
        linear: server({ authorization: 'Bearer old', 'X-Team': 'a' }),
        notes: {
          type: 'http',
          url: 'https://other.test/mcp',
          headers: { Authorization: 'Bearer mine' },
        },
      },
      projects: { [project]: { mcpServers: { linear: server({ 'X-Org': 'b' }) } } },
    });
  });

  test('writes no token to the configuration or to a log', async () => {
    await signIn();
    await signIn('bad-code');
    const written = JSON.stringify(spies.map((spy) => spy.mock.calls));
    expect(written).toContain('mcp-oauth');
    for (const text of [written, await readFile(configFile, 'utf8')]) {
      expect(text).not.toMatch(/access-\d|refresh-\d|good-code|code_challenge/);
    }
  });

  test.each([
    ['refuses it', async () => ({ error: 'refused', message: 'not a member' })],
    [
      'cannot be reached',
      async () => {
        throw new Error('offline');
      },
    ],
  ])('fails, and keeps the old header, when the server %s', async (_name, answer) => {
    request.mockImplementation(answer);
    const before = JSON.parse(await readFile(configFile, 'utf8'));
    expect((await signIn()).success).toBe(false);
    expect(JSON.parse(await readFile(configFile, 'utf8'))).toEqual(before);
  });

  test('fails, and stores nothing, when the old header cannot be removed', async () => {
    const started = await startOAuthFlow('linear', fixture.mcpUrl, project, 'https://funny.test', {
      projectId: 'p1',
      claudeConfigDir: configDir,
    });
    await chmod(configFile, 0o400);
    const result = await handleOAuthCallback('good-code', started._unsafeUnwrap().state);
    await chmod(configFile, 0o600);
    expect(result.success).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  test('is refused before any page opens for a server without https', async () => {
    const started = await startOAuthFlow(
      'linear',
      'http://mcp.example.com/mcp',
      project,
      'https://funny.test',
      { projectId: 'p1', claudeConfigDir: configDir },
    );
    expect(started._unsafeUnwrapErr().message).toContain('must use https');
  });
});

describe('the sign-ins of a start', () => {
  const thread = (fields: Partial<RuntimeThreadRecord> = {}) =>
    ({ id: 't1', userId: 'u1', projectId: 'p1', ...fields }) as RuntimeThreadRecord;
  const connection = { id: 'mc1', serverName: 'linear', serverUrl: 'https://mcp.test/mcp' };

  test('an entry has the relay address and the thread token, no token of the server', async () => {
    request.mockResolvedValue({ connections: [connection] });
    const signIns = await loadSignedInServers(thread());
    expect(request).toHaveBeenCalledWith('data:list_mcp_connections', { threadId: 't1' });
    expect(signIns?.entry(connection, undefined)).toEqual({
      type: 'http',
      url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/mcp-remote\/mc1$/),
      headers: { Authorization: expect.stringMatching(/^Bearer \S+$/) },
    });
  });

  test('a sandbox thread asks for nothing', async () => {
    expect(await loadSignedInServers(thread({ runtime: 'sandbox' }))).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
  });

  test('a read-only thread asks for nothing, so its start logs no refusal', async () => {
    expect(await loadSignedInServers(thread({ readOnly: 1 }))).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
  });

  test('a server that cannot answer (an older one refuses) starts the agent without them', async () => {
    request.mockResolvedValue({ type: 'data:ack', success: false, error: 'not allowed' });
    expect(await loadSignedInServers(thread())).toBeUndefined();
  });
});

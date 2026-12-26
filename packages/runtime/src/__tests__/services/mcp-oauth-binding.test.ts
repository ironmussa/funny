import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

const safeFetch = (() => vi.fn())();
mock.module('../../lib/ssrf-guard.js', () => ({ safeFetch, safeFetchUserUrl: safeFetch }));

import {
  authorizationUrl,
  signInConfirmation,
  tokenResource,
} from '../../services/mcp-oauth-binding.js';
import { handleOAuthCallback, startOAuthFlow } from '../../services/mcp-oauth.js';

const refusal = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    return JSON.stringify(error);
  }
  return 'not refused';
};

describe('tokenResource', () => {
  test('is the server URL, or the stated resource that covers it', () => {
    expect(tokenResource('https://mcp.test/mcp#x', undefined)).toBe('https://mcp.test/mcp');
    expect(tokenResource('https://mcp.test/mcp', 'https://mcp.test')).toBe('https://mcp.test');
    expect(tokenResource('https://mcp.test/mcp', 'https://mcp.test/mcp')).toBe(
      'https://mcp.test/mcp',
    );
  });

  test.each(['https://api.victim.test/', 'https://mcp.test/other', 'https://mcp.test/mc', 'x'])(
    'refuses metadata for %s',
    (stated) => {
      expect(refusal(() => tokenResource('https://mcp.test/mcp', stated))).toContain(
        'states another resource',
      );
    },
  );
});

describe('signInConfirmation', () => {
  const endpoints = (host: string) => ({
    issuer: `https://${host}`,
    authorization_endpoint: `https://${host}/authorize`,
    token_endpoint: `https://${host}/token`,
  });

  test('is asked for when any step leaves the MCP server’s host', () => {
    expect(signInConfirmation('https://mcp.test/', endpoints('mcp.test'))).toBeUndefined();
    expect(
      signInConfirmation('https://mcp.test/', {
        ...endpoints('mcp.test'),
        authorization_endpoint: 'https://victim.test/authorize',
      }),
    ).toEqual({ serverHost: 'mcp.test', signInHosts: ['victim.test'] });
  });
});

test('authorizationUrl keeps the endpoint’s own query and refuses anything but a web page', () => {
  expect(authorizationUrl('https://a.test/authorize?tenant=1', { state: 's' })).toBe(
    'https://a.test/authorize?tenant=1&state=s',
  );
  expect(refusal(() => authorizationUrl('javascript:alert(1)', {}))).toContain(
    'invalid authorization endpoint',
  );
});

describe('the sign-in flow', () => {
  const requests: { url: string; body: string }[] = [];

  beforeEach(() => {
    requests.length = 0;
    safeFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      requests.push({ url, body: String(init?.body ?? '') });
      if (url === 'https://mcp.test/mcp') {
        const metadata = 'https://mcp.test/.well-known/oauth-protected-resource/mcp';
        return new Response('', {
          status: 401,
          headers: { 'www-authenticate': `Bearer resource_metadata="${metadata}"` },
        });
      }
      if (url.includes('oauth-protected-resource')) {
        return Response.json({
          resource: 'https://mcp.test/mcp',
          authorization_servers: ['https://auth.test'],
        });
      }
      if (url.includes('oauth-authorization-server')) {
        return Response.json({
          issuer: 'https://auth.test',
          authorization_endpoint: 'https://auth.test/authorize',
          token_endpoint: 'https://auth.test/token',
          registration_endpoint: 'https://auth.test/register',
        });
      }
      if (url.endsWith('/register')) return Response.json({ client_id: 'c1', redirect_uris: [] });
      return new Response('stop here', { status: 400 });
    });
  });
  afterEach(() => safeFetch.mockReset());

  test('asks for a token for the MCP server, in both requests, and says where the sign-in is', async () => {
    const started = (
      await startOAuthFlow('notes', 'https://mcp.test/mcp', '/p', 'https://funny.test', {
        projectId: 'p1',
      })
    )._unsafeUnwrap();
    expect(started.confirm).toEqual({ serverHost: 'mcp.test', signInHosts: ['auth.test'] });
    expect(new URL(started.authUrl).searchParams.get('resource')).toBe('https://mcp.test/mcp');

    await handleOAuthCallback('code', started.state);
    const token = requests.find(({ url }) => url === 'https://auth.test/token');
    expect(new URLSearchParams(token?.body).get('resource')).toBe('https://mcp.test/mcp');
  });
});

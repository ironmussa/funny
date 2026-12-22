/**
 * Tests for the SSRF guard. Verifies private/loopback/link-local destinations
 * are rejected for both IP literals and resolved hostnames.
 */

import { describe, test, expect, vi, beforeEach, afterEach, type Mock, mock } from 'bun:test';

import { mocked, stubGlobal, unstubAllGlobals } from '@funny/test-kit';

mock.module('dns/promises', () => ({
  lookup: vi.fn(),
}));

import type { LookupAddress } from 'dns';
import { lookup } from 'dns/promises';

import { assertSafeOutboundUrl, safeFetch, safeFetchUserUrl } from '../../lib/ssrf-guard.js';

// SAFETY: ssrf-guard calls lookup(hostname, { all: true }) which returns LookupAddress[],
// but mocked picks the single-result overload. Cast to allow array mock values.
// oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test stub with partial shape
const mockLookup = mocked(lookup) as unknown as {
  mockReset(): void;
  mockResolvedValueOnce(value: LookupAddress[]): void;
};

describe('assertSafeOutboundUrl', () => {
  beforeEach(() => {
    mockLookup.mockReset();
  });

  afterEach(() => {
    mockLookup.mockReset();
  });

  test('rejects malformed URLs', async () => {
    await expect(assertSafeOutboundUrl('not-a-url')).rejects.toThrow(/Invalid URL/);
  });

  test('rejects non-http(s) schemes', async () => {
    await expect(assertSafeOutboundUrl('ftp://example.com')).rejects.toThrow(/non-http\(s\)/);
    await expect(assertSafeOutboundUrl('file:///etc/passwd')).rejects.toThrow(/non-http\(s\)/);
  });

  test('rejects URLs with embedded credentials', async () => {
    await expect(assertSafeOutboundUrl('https://user:pw@example.com')).rejects.toThrow(
      /embedded credentials/,
    );
  });

  test('rejects loopback IPv4 literal', async () => {
    await expect(assertSafeOutboundUrl('http://127.0.0.1/x')).rejects.toThrow(/private\/loopback/);
  });

  test('rejects AWS metadata IP', async () => {
    // After HI-5: the 169.254/16 range is now classified more specifically
    // as `cloud-metadata/link-local` so the reason wording changed. The
    // expectation here only checks that the IP is refused — the reason
    // message stays human-readable and may evolve.
    await expect(assertSafeOutboundUrl('http://169.254.169.254/latest/meta-data/')).rejects.toThrow(
      /cloud-metadata|link-local|Refusing/,
    );
  });

  test('rejects RFC1918 ranges', async () => {
    await expect(assertSafeOutboundUrl('http://10.0.0.5')).rejects.toThrow(/private\/loopback/);
    await expect(assertSafeOutboundUrl('http://172.16.5.5')).rejects.toThrow(/private\/loopback/);
    await expect(assertSafeOutboundUrl('http://192.168.1.1')).rejects.toThrow(/private\/loopback/);
  });

  test('rejects IPv6 loopback', async () => {
    await expect(assertSafeOutboundUrl('http://[::1]/x')).rejects.toThrow(/private\/loopback/);
  });

  test('rejects an IPv4 address wrapped in an IPv6 one, however it is written', async () => {
    for (const host of ['[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[64:ff9b::7f00:1]']) {
      await expect(assertSafeOutboundUrl(`http://${host}/x`)).rejects.toThrow(/private\/loopback/);
    }
    await expect(
      assertSafeOutboundUrl('http://[::ffff:169.254.169.254]/', { rejectPrivate: false }),
    ).rejects.toThrow(/cloud-metadata/);
  });

  test('rejects hostname that resolves to private IP', async () => {
    mockLookup.mockResolvedValueOnce([{ address: '10.0.0.5', family: 4 }]);
    await expect(assertSafeOutboundUrl('https://internal.example.com')).rejects.toThrow(
      /resolves to private/,
    );
  });

  test('rejects hostname where ANY record is private (mixed result)', async () => {
    mockLookup.mockResolvedValueOnce([
      { address: '8.8.8.8', family: 4 },
      { address: '10.0.0.5', family: 4 },
    ]);
    await expect(assertSafeOutboundUrl('https://mixed.example.com')).rejects.toThrow(
      /resolves to private/,
    );
  });

  test('allows hostname that resolves to public IP', async () => {
    mockLookup.mockResolvedValueOnce([{ address: '8.8.8.8', family: 4 }]);
    await expect(assertSafeOutboundUrl('https://public.example.com')).resolves.toBeUndefined();
  });

  test('allows public IPv4 literal', async () => {
    await expect(assertSafeOutboundUrl('https://8.8.8.8/x')).resolves.toBeUndefined();
  });
});

// ─────────────────────────────────────────────────────────────
// Security HI-5 — safeFetchUserUrl & cloud-metadata policy
// ─────────────────────────────────────────────────────────────

describe('assertSafeOutboundUrl with LAN-OK policy (rejectPrivate=false)', () => {
  test('still blocks cloud-metadata IPv4 (169.254.169.254)', async () => {
    await expect(
      assertSafeOutboundUrl('http://169.254.169.254/latest/meta-data/', {
        rejectPrivate: false,
      }),
    ).rejects.toThrow(/cloud-metadata|link-local/);
  });

  test('still blocks 0.0.0.0/8 (this-network IMDS alias)', async () => {
    await expect(
      assertSafeOutboundUrl('http://0.0.0.0/x', { rejectPrivate: false }),
    ).rejects.toThrow(/cloud-metadata|this-network|link-local/);
  });

  test('still blocks fe80:: IPv6 link-local', async () => {
    await expect(
      assertSafeOutboundUrl('http://[fe80::1]/x', { rejectPrivate: false }),
    ).rejects.toThrow(/link-local/);
  });

  test('allows loopback IPv4 (legit LAN launcher)', async () => {
    await expect(
      assertSafeOutboundUrl('http://127.0.0.1:8080/x', { rejectPrivate: false }),
    ).resolves.toBeUndefined();
  });

  test('allows RFC1918 IPv4 (legit LAN launcher)', async () => {
    await expect(
      assertSafeOutboundUrl('http://192.168.1.50:8080/x', { rejectPrivate: false }),
    ).resolves.toBeUndefined();
  });
});

describe('safeFetchUserUrl (security HI-5)', () => {
  beforeEach(() => {
    mockLookup.mockReset();
  });

  afterEach(() => {
    unstubAllGlobals();
    mockLookup.mockReset();
  });

  test('blocks IMDS even though the helper allows RFC1918', async () => {
    // No `mockLookup` call — IMDS is checked against the literal IP, no DNS needed.
    await expect(safeFetchUserUrl('http://169.254.169.254/latest/meta-data/')).rejects.toThrow(
      /cloud-metadata|link-local/,
    );
  });

  test('refuses non-http(s) schemes', async () => {
    await expect(safeFetchUserUrl('ftp://example.com/x')).rejects.toThrow(/non-http/);
  });

  test('refuses URLs with embedded credentials', async () => {
    await expect(safeFetchUserUrl('http://user:pw@example.com/x')).rejects.toThrow(
      /embedded credentials/,
    );
  });

  // We deliberately skip the success-case round trip — that would attempt a
  // real fetch against the destination. The guard's contract is "validate
  // then delegate to fetch", and the validation behaviour is covered above.
});

describe('safeFetch DNS rebinding pinning (security HI-6)', () => {
  let fetchMock: Mock<(url: string, init?: RequestInit) => Promise<Response>>;

  beforeEach(() => {
    mockLookup.mockReset();
    fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response('ok'));
    stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    unstubAllGlobals();
    mockLookup.mockReset();
  });

  test('rewrites HTTP hostnames to the validated literal IP and preserves Host', async () => {
    mockLookup.mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }]);

    await safeFetch('http://example.com:8080/path?q=1', { headers: { Accept: 'text/plain' } });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://93.184.216.34:8080/path?q=1');
    const headers = new Headers(init?.headers);
    expect(headers.get('Host')).toBe('example.com:8080');
    expect(headers.get('Accept')).toBe('text/plain');
  });

  test('keeps HTTPS hostnames intact to preserve SNI and certificate verification', async () => {
    mockLookup.mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }]);

    await safeFetch('https://example.com/path');

    expect(fetchMock).toHaveBeenCalledWith('https://example.com/path', {
      redirect: 'manual',
    });
  });

  test('applies the same HTTP pinning to LAN-OK user URLs', async () => {
    mockLookup.mockResolvedValueOnce([{ address: '192.168.1.50', family: 4 }]);

    await safeFetchUserUrl('http://launcher.example.test/start');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://192.168.1.50/start');
    expect(new Headers(init?.headers).get('Host')).toBe('launcher.example.test');
  });
});

describe('redirects', () => {
  let fetchMock: Mock<(url: string, init?: RequestInit) => Promise<Response>>;
  const redirect = (location: string, status = 302) =>
    new Response(null, { status, headers: { location } });

  beforeEach(() => {
    fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response('ok'));
    stubGlobal('fetch', fetchMock);
  });

  afterEach(() => unstubAllGlobals());

  test('are never followed to an address the first URL could not name', async () => {
    fetchMock.mockResolvedValueOnce(redirect('http://127.0.0.1:9000/admin'));
    await expect(safeFetch('https://8.8.8.8/start')).rejects.toThrow(/private\/loopback/);
    fetchMock.mockResolvedValueOnce(redirect('http://169.254.169.254/latest'));
    await expect(safeFetchUserUrl('http://192.168.1.50/start')).rejects.toThrow(/cloud-metadata/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('are followed to a public address, without the credentials of the first origin', async () => {
    fetchMock.mockResolvedValueOnce(redirect('https://1.1.1.1/next'));
    const response = await safeFetch('https://8.8.8.8/start', {
      headers: { Authorization: 'Bearer secret', Accept: 'application/json' },
    });
    expect(await response.text()).toBe('ok');
    const [url, init] = fetchMock.mock.calls[1]!;
    expect(url).toBe('https://1.1.1.1/next');
    expect(new Headers(init?.headers).has('authorization')).toBe(false);
    expect(new Headers(init?.headers).get('accept')).toBe('application/json');
  });

  test('of a request with a body are refused', async () => {
    fetchMock.mockResolvedValueOnce(redirect('https://1.1.1.1/token', 307));
    await expect(
      safeFetch('https://8.8.8.8/token', { method: 'POST', body: 'code=1' }),
    ).rejects.toThrow(/Refusing to redirect a POST/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('end after a few hops', async () => {
    fetchMock.mockImplementation(async () => redirect('https://8.8.8.8/again'));
    await expect(safeFetch('https://8.8.8.8/start')).rejects.toThrow(/more than 5 redirects/);
  });
});

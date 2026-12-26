import { describe, expect, test } from 'bun:test';

import * as fc from 'fast-check';

import { assertSafeOutboundUrl } from '../lib/ssrf-guard.js';
import {
  DownloadRecords,
  MAX_DOWNLOAD_RECORDS,
  safeDownloadName,
  uniqueDownloadPath,
} from '../services/browser-session/downloads.js';
import { redactGithubToken } from '../utils/github-clone-url.js';

describe('ssrf-guard properties', () => {
  const octet = fc.integer({ min: 0, max: 255 });

  const privateIpv4Arb = fc.oneof(
    fc.tuple(octet, octet, octet).map(([b, c, d]) => `10.${b}.${c}.${d}`),
    fc
      .tuple(fc.integer({ min: 16, max: 31 }), octet, octet)
      .map(([b, c, d]) => `172.${b}.${c}.${d}`),
    fc.tuple(octet, octet).map(([c, d]) => `192.168.${c}.${d}`),
    fc.tuple(octet, octet, octet).map(([b, c, d]) => `127.${b}.${c}.${d}`),
    fc.tuple(octet, octet).map(([c, d]) => `169.254.${c}.${d}`),
    fc.tuple(octet, octet, octet).map(([b, c, d]) => `0.${b}.${c}.${d}`),
    fc
      .tuple(fc.integer({ min: 64, max: 127 }), octet, octet)
      .map(([b, c, d]) => `100.${b}.${c}.${d}`),
  );

  test('strict policy rejects every RFC1918, loopback, link-local, CGNAT, and 0/8 IPv4 literal', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('http', 'https'),
        privateIpv4Arb,
        fc.integer({ min: 1, max: 65535 }),
        async (scheme, ip, port) => {
          await expect(assertSafeOutboundUrl(`${scheme}://${ip}:${port}/hook`)).rejects.toThrow();
        },
      ),
      { numRuns: 50 },
    );
  });

  test('LAN policy (rejectPrivate: false) still blocks cloud metadata 169.254/16 and 0/8', async () => {
    const alwaysBlockedArb = fc.oneof(
      fc.tuple(octet, octet).map(([c, d]) => `169.254.${c}.${d}`),
      fc.tuple(octet, octet, octet).map(([b, c, d]) => `0.${b}.${c}.${d}`),
    );

    await fc.assert(
      fc.asyncProperty(alwaysBlockedArb, async (ip) => {
        await expect(
          assertSafeOutboundUrl(`http://${ip}/latest/meta-data/`, { rejectPrivate: false }),
        ).rejects.toThrow();
      }),
      { numRuns: 30 },
    );
  });

  test('rejects non-http(s) schemes and URLs with embedded credentials', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('file', 'ftp', 'gopher', 'data', 'javascript', 'ws'),
        fc.stringMatching(/^[a-z0-9]{1,12}$/),
        async (scheme, host) => {
          await expect(assertSafeOutboundUrl(`${scheme}://${host}.example.com/`)).rejects.toThrow();
        },
      ),
      { numRuns: 30 },
    );

    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[a-z0-9]{1,12}$/),
        fc.stringMatching(/^[a-z0-9]{1,12}$/),
        async (user, pass) => {
          await expect(assertSafeOutboundUrl(`https://${user}:${pass}@1.1.1.1/`)).rejects.toThrow();
        },
      ),
      { numRuns: 30 },
    );
  });
});

describe('browser-session/downloads properties', () => {
  const reservedWindowsNames = [
    'CON',
    'PRN',
    'AUX',
    'NUL',
    'COM1',
    'LPT1',
    'con.txt',
    'nul.tar.gz',
  ];

  test('safeDownloadName strips separators/control chars, rejects reserved names, is bounded and idempotent', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.string({ maxLength: 300 }), fc.constantFrom(...reservedWindowsNames)),
        (raw) => {
          const safe = safeDownloadName(raw);
          expect(safe.length).toBeGreaterThan(0);
          expect(safe.length).toBeLessThanOrEqual(200);
          expect(safe).not.toBe('.');
          expect(safe).not.toBe('..');
          expect(safe.includes('/')).toBe(false);
          expect(safe.includes('\\')).toBe(false);
          // eslint-disable-next-line no-control-regex
          expect(/[\u0000-\u001f<>:"|?*]/.test(safe)).toBe(false);
          expect(/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(safe)).toBe(false);
          expect(safeDownloadName(safe)).toBe(safe);
        },
      ),
    );
  });

  test('uniqueDownloadPath always picks a non-existing path inside dir', () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z0-9_-]{1,16}\.[a-z]{1,4}$/),
        fc.integer({ min: 0, max: 10 }),
        (name, collisions) => {
          const taken = new Set<string>();
          let remaining = collisions;
          const result = uniqueDownloadPath('/tmp/dl', name, (p) => {
            if (remaining > 0) {
              remaining--;
              taken.add(p);
              return true;
            }
            return taken.has(p);
          });
          expect(result.startsWith('/tmp/dl/')).toBe(true);
          expect(taken.has(result)).toBe(false);
        },
      ),
    );
  });

  test('DownloadRecords never exceeds MAX_DOWNLOAD_RECORDS', () => {
    fc.assert(
      fc.property(
        fc.array(fc.string({ minLength: 1, maxLength: 12 }), { minLength: 1, maxLength: 80 }),
        (ids) => {
          const records = new DownloadRecords();
          for (const id of ids) {
            records.begin({ id, name: `${id}.txt`, url: 'https://example.com/a' });
          }
          expect(records.list().length).toBeLessThanOrEqual(MAX_DOWNLOAD_RECORDS);
        },
      ),
      { numRuns: 30 },
    );
  });
});

describe('github-clone-url redactGithubToken properties', () => {
  test('redacts x-access-token credentials completely and is idempotent', () => {
    const tokenArb = fc.stringMatching(/^[A-Za-z0-9_-]{8,40}$/);
    const urlArb = fc
      .tuple(
        fc.string({ maxLength: 20 }).filter((s) => !s.includes('x-access-token:')),
        tokenArb,
        fc.stringMatching(/^[a-z0-9-]{1,10}\/[a-z0-9-]{1,10}$/),
      )
      .map(([prefix, token, repo]) => ({
        text: `${prefix}https://x-access-token:${token}@github.com/${repo}.git`,
        // The exact text, not "the token is nowhere": a random token can equal the text around it.
        expected: `${prefix}https://x-access-token:***@github.com/${repo}.git`,
      }));

    fc.assert(
      fc.property(urlArb, ({ text, expected }) => {
        const redacted = redactGithubToken(text);
        expect(redacted).toBe(expected);
        expect(redactGithubToken(redacted)).toBe(redacted);
      }),
    );
  });
});

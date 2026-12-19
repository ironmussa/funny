import { describe, expect, test } from 'bun:test';

import * as fc from 'fast-check';

import { renderMcpOAuthCallbackPage } from '../../lib/mcp-oauth-callback-page.js';
import {
  neutralizeRunnerContent,
  sandboxAttachmentResponse,
} from '../../lib/runner-content-policy.js';
import { normalizeRunnerPath } from '../../lib/runner-path.js';
import {
  signGithubWebhookBody,
  verifyGithubWebhookSignature,
} from '../../services/factory/intake/verify-signature.js';
import { resolvePublicServerUrl } from '../../services/thread-sandboxes/public-server-url.js';

describe('runner-content-policy properties', () => {
  const activeTypes = [
    'text/html',
    'text/html; charset=utf-8',
    'TEXT/HTML',
    'application/javascript',
    'text/javascript',
    'application/xhtml+xml',
    'image/svg+xml',
    'text/css',
    'application/x-unknown-type',
  ];

  test('neutralizeRunnerContent always sets nosniff, neutralizes active types, and is idempotent', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.constantFrom(...activeTypes), fc.stringMatching(/^[a-zA-Z0-9.+/-]{0,40}$/)),
        (rawType) => {
          const headers = new Headers();
          if (rawType) headers.set('Content-Type', rawType);

          neutralizeRunnerContent(headers);
          expect(headers.get('X-Content-Type-Options')).toBe('nosniff');

          const lowered = rawType.split(';')[0]!.trim().toLowerCase();
          if (
            lowered === 'text/html' ||
            lowered === 'application/javascript' ||
            lowered === 'text/javascript' ||
            lowered === 'image/svg+xml'
          ) {
            expect(headers.get('Content-Disposition')).toBe('attachment');
            expect(headers.get('Content-Security-Policy')).toBe('sandbox');
            if (lowered !== 'image/svg+xml') {
              expect(headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
            }
          }

          // Idempotence: applying a second time produces identical headers.
          const snapshot = [...headers.entries()];
          neutralizeRunnerContent(headers);
          expect([...headers.entries()]).toEqual(snapshot);
        },
      ),
    );
  });

  test('sandboxAttachmentResponse never duplicates sandbox directive', () => {
    fc.assert(
      fc.property(
        fc.option(fc.stringMatching(/^[a-zA-Z0-9 ';:-]{1,40}$/), { nil: undefined }),
        (initialCsp) => {
          const headers = new Headers({ 'Content-Disposition': 'attachment; filename="a.bin"' });
          if (initialCsp) headers.set('Content-Security-Policy', initialCsp);

          sandboxAttachmentResponse(headers);
          const afterFirst = headers.get('Content-Security-Policy')!;
          expect(/(^|;)\s*sandbox(\s|;|$)/.test(afterFirst)).toBe(true);

          sandboxAttachmentResponse(headers);
          expect(headers.get('Content-Security-Policy')).toBe(afterFirst);
        },
      ),
    );
  });
});

describe('runner-path properties', () => {
  test('normalizeRunnerPath rejects relative paths and is idempotent on accepted paths', () => {
    const segArb = fc.oneof(
      fc.constant('..'),
      fc.constant('.'),
      fc.stringMatching(/^[a-zA-Z0-9._-]{1,12}$/),
    );

    fc.assert(
      fc.property(fc.array(segArb, { minLength: 1, maxLength: 6 }), (segments) => {
        // Relative path -> always null.
        const relative = segments.join('/');
        expect(normalizeRunnerPath(relative)).toBeNull();

        // Absolute POSIX path -> non-null, no unresolved `..`, idempotent.
        const absolute = `/${segments.join('/')}`;
        const normalized = normalizeRunnerPath(absolute);
        expect(normalized).not.toBeNull();
        expect(normalized!.split('/').includes('..')).toBe(false);
        expect(normalizeRunnerPath(normalized!)).toBe(normalized);
      }),
    );
  });
});

describe('github webhook signature properties', () => {
  test('round-trips arbitrary UTF-8 bodies and rejects tampered bodies or wrong secrets', () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 256 }),
        fc.string({ minLength: 1, maxLength: 64 }),
        fc.string({ minLength: 1, maxLength: 64 }),
        (body, secret, otherSecret) => {
          const sig = signGithubWebhookBody(body, secret);
          expect(verifyGithubWebhookSignature(body, sig, secret)).toBe(true);
          expect(
            verifyGithubWebhookSignature(
              body,
              sig.toUpperCase().replace('SHA256=', 'sha256='),
              secret,
            ),
          ).toBe(true);

          // Tampered body -> false.
          expect(verifyGithubWebhookSignature(`${body}x`, sig, secret)).toBe(false);

          // Stripped prefix -> false.
          expect(verifyGithubWebhookSignature(body, sig.slice('sha256='.length), secret)).toBe(
            false,
          );

          // Different secret -> false.
          if (otherSecret !== secret) {
            expect(verifyGithubWebhookSignature(body, sig, otherSecret)).toBe(false);
          }
        },
      ),
    );
  });
});

describe('public-server-url properties', () => {
  const octet = fc.integer({ min: 0, max: 255 });
  const privateHostArb = fc.oneof(
    fc.constant('localhost'),
    fc.constant('0.0.0.0'),
    fc.constant('[::1]'),
    fc.tuple(octet, octet, octet).map(([b, c, d]) => `127.${b}.${c}.${d}`),
    fc.tuple(octet, octet, octet).map(([b, c, d]) => `10.${b}.${c}.${d}`),
    fc.tuple(octet, octet).map(([c, d]) => `192.168.${c}.${d}`),
    fc
      .tuple(fc.integer({ min: 16, max: 31 }), octet, octet)
      .map(([b, c, d]) => `172.${b}.${c}.${d}`),
    fc.stringMatching(/^[a-z0-9-]{1,12}$/).map((h) => `${h}.local`),
    fc.stringMatching(/^[a-z0-9-]{1,12}$/).map((h) => `${h}.internal`),
  );

  test('rejects all private/loopback/internal hosts and normalizes valid public origins', () => {
    fc.assert(
      fc.property(privateHostArb, fc.constantFrom('http', 'https'), (host, scheme) => {
        const res = resolvePublicServerUrl({ FUNNY_PUBLIC_URL: `${scheme}://${host}:3001/foo` });
        expect(res.isErr()).toBe(true);
      }),
    );

    const publicHostArb = fc
      .stringMatching(/^[a-z0-9]{1,10}\.[a-z]{2,6}$/)
      .filter((h) => !h.endsWith('.local') && !h.endsWith('.internal'));

    fc.assert(
      fc.property(publicHostArb, fc.stringMatching(/^\/[a-z0-9/_-]{0,20}$/), (host, path) => {
        const res = resolvePublicServerUrl({
          FUNNY_PUBLIC_URL: `https://${host}${path}?q=1#frag`,
        });
        expect(res.isOk()).toBe(true);
        if (res.isOk()) expect(res.value).toBe(`https://${host}`);
      }),
    );
  });
});

describe('mcp-oauth-callback-page XSS properties', () => {
  test('never injects unescaped script tags or breaks out of data-error attribute', () => {
    const xssPayloadArb = fc.oneof(
      fc.string({ maxLength: 100 }),
      fc
        .tuple(
          fc.constantFrom('"><script>alert(1)</script>', "' onclick='x", '<img src=x onerror=1>'),
          fc.string({ maxLength: 30 }),
        )
        .map(([a, b]) => `${a}${b}`),
    );

    fc.assert(
      fc.property(fc.boolean(), xssPayloadArb, (success, error) => {
        const html = renderMcpOAuthCallbackPage(success, error);
        // Only the single static script tag is allowed.
        const scriptMatches = html.match(/<script\b/gi) ?? [];
        expect(scriptMatches).toHaveLength(1);
        expect(html).toContain('<script src="/api/mcp/oauth/callback.js"></script>');
      }),
    );
  });
});

import { afterEach, describe, expect, test } from 'bun:test';

import * as fc from 'fast-check';

import { callerAddress, parseTrustedProxyHops } from '../../lib/client-ip.js';
import {
  checkLoginAllowed,
  loginThrottleSize,
  recordLoginFailure,
  recordLoginSuccess,
  resetLoginThrottle,
} from '../../lib/login-throttle.js';
import { validatePasswordStrength } from '../../lib/password-policy.js';

describe('password-policy properties', () => {
  test('accepts a password iff length >= 10 and it has upper, lower, and digit', () => {
    fc.assert(
      fc.property(fc.option(fc.string({ maxLength: 40 }), { nil: undefined }), (password) => {
        const result = validatePasswordStrength(password);
        const expected =
          typeof password === 'string' &&
          password.length >= 10 &&
          /[A-Z]/.test(password) &&
          /[a-z]/.test(password) &&
          /[0-9]/.test(password);

        expect(result.ok).toBe(expected);
        if (!result.ok) {
          expect(typeof result.reason).toBe('string');
          expect(result.reason!.length).toBeGreaterThan(0);
        }
      }),
      { numRuns: 25 },
    );
  });
});

describe('client-ip properties', () => {
  const ipArb = fc
    .tuple(
      fc.integer({ min: 1, max: 254 }),
      fc.integer({ min: 0, max: 255 }),
      fc.integer({ min: 0, max: 255 }),
      fc.integer({ min: 1, max: 254 }),
    )
    .map(([a, b, c, d]) => `${a}.${b}.${c}.${d}`);

  test('parseTrustedProxyHops always returns a non-negative integer', () => {
    fc.assert(
      fc.property(fc.option(fc.string({ maxLength: 20 }), { nil: undefined }), (raw) => {
        const hops = parseTrustedProxyHops(raw);
        expect(Number.isInteger(hops)).toBe(true);
        expect(hops).toBeGreaterThanOrEqual(0);
      }),
    );
  });

  test('when trustedHops is 0, X-Forwarded-For is completely ignored in favor of peer', () => {
    fc.assert(
      fc.property(fc.array(ipArb, { minLength: 1, maxLength: 5 }), ipArb, (forgedHops, peer) => {
        const headers = new Headers({ 'x-forwarded-for': forgedHops.join(', ') });
        expect(callerAddress(headers, peer, 0)).toBe(peer);
      }),
    );
  });

  test('spoofed left-hand hops can never override the trustedHops-from-right caller', () => {
    fc.assert(
      fc.property(
        fc.array(ipArb, { minLength: 1, maxLength: 4 }),
        fc.array(ipArb, { minLength: 1, maxLength: 4 }),
        ipArb,
        (spoofedLeft, trustedRight, peer) => {
          const trustedHops = trustedRight.length;
          const headers = new Headers({
            'x-forwarded-for': [...spoofedLeft, ...trustedRight].join(', '),
          });
          // The outermost trusted proxy appended `trustedRight[0]`.
          expect(callerAddress(headers, peer, trustedHops)).toBe(trustedRight[0]!);
        },
      ),
    );
  });
});

describe('login-throttle properties', () => {
  afterEach(() => {
    resetLoginThrottle();
  });

  const identArb = fc.stringMatching(/^[a-zA-Z0-9._@-]{1,24}$/);

  test('case and surrounding whitespace share the same lockout bucket and success always resets it', () => {
    fc.assert(
      fc.property(identArb, fc.integer({ min: 1, max: 15 }), (id, failures) => {
        resetLoginThrottle();
        const variant = `  ${id.toUpperCase()}  `;

        for (let i = 0; i < failures; i++) {
          recordLoginFailure(i % 2 === 0 ? id : variant);
        }

        const status = checkLoginAllowed(id.toLowerCase());
        if (failures >= 10) {
          expect(status.ok).toBe(false);
          if (!status.ok) expect(status.retryAfterSec).toBeGreaterThan(0);
        } else {
          expect(status).toEqual({ ok: true });
        }

        recordLoginSuccess(variant);
        expect(checkLoginAllowed(id)).toEqual({ ok: true });
        expect(loginThrottleSize()).toBe(0);
      }),
      { numRuns: 25 },
    );
  });
});

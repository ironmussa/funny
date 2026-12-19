import { beforeEach, describe, expect, test } from 'bun:test';

import * as fc from 'fast-check';

import {
  resetForwardedIdentityNonceCacheForTests,
  signForwardedIdentity,
  verifyForwardedIdentity,
  type ForwardedIdentity,
} from '../forwarded-identity.js';
import {
  buildSignedMediaUrl,
  MEDIA_SIG_PARAMS,
  signMediaClaim,
  verifyMediaUrl,
  type MediaUrlClaim,
} from '../media-url-signature.js';

const nonEmptyStrArb = fc.string({ minLength: 1, maxLength: 64 });
const secretArb = fc.string({ minLength: 8, maxLength: 64 });

describe('media-url-signature properties', () => {
  test('buildSignedMediaUrl round-trips through verifyMediaUrl before expiry', () => {
    const claimArb: fc.Arbitrary<MediaUrlClaim> = fc.record({
      path: nonEmptyStrArb,
      userId: nonEmptyStrArb,
      expires: fc.integer({ min: 10_000, max: 2_000_000_000_000 }),
    });

    fc.assert(
      fc.property(
        claimArb,
        secretArb,
        fc.integer({ min: 1, max: 9_999 }),
        (claim, secret, deltaBeforeExpiry) => {
          const url = new URL(buildSignedMediaUrl('https://runner.example.com/', claim, secret));
          const now = claim.expires - deltaBeforeExpiry;

          const verified = verifyMediaUrl(
            {
              path: url.searchParams.get(MEDIA_SIG_PARAMS.path),
              userId: url.searchParams.get(MEDIA_SIG_PARAMS.userId),
              expires: url.searchParams.get(MEDIA_SIG_PARAMS.expires),
              signature: url.searchParams.get(MEDIA_SIG_PARAMS.signature),
            },
            secret,
            now,
          );

          expect(verified).toEqual({ ok: true, claim });
        },
      ),
    );
  });

  test('rejects expired claims at or after expires and rejects wrong secrets or tampered fields', () => {
    const claimArb: fc.Arbitrary<MediaUrlClaim> = fc.record({
      path: nonEmptyStrArb,
      userId: nonEmptyStrArb,
      expires: fc.integer({ min: 10_000, max: 2_000_000_000_000 }),
    });

    fc.assert(
      fc.property(
        claimArb,
        secretArb,
        secretArb,
        fc.integer({ min: 0, max: 100_000 }),
        (claim, secret, otherSecret, afterDelta) => {
          const sig = signMediaClaim(claim, secret);

          // At or after expiry -> expired.
          const expired = verifyMediaUrl(
            { path: claim.path, userId: claim.userId, expires: claim.expires, signature: sig },
            secret,
            claim.expires + afterDelta,
          );
          expect(expired).toEqual({ ok: false, reason: 'expired' });

          // Different secret -> bad-signature.
          if (otherSecret !== secret) {
            const wrongSecret = verifyMediaUrl(
              { path: claim.path, userId: claim.userId, expires: claim.expires, signature: sig },
              otherSecret,
              claim.expires - 1,
            );
            expect(wrongSecret).toEqual({ ok: false, reason: 'bad-signature' });
          }

          // Tampered path -> bad-signature.
          const tamperedPath = verifyMediaUrl(
            {
              path: `${claim.path}/tampered`,
              userId: claim.userId,
              expires: claim.expires,
              signature: sig,
            },
            secret,
            claim.expires - 1,
          );
          expect(tamperedPath).toEqual({ ok: false, reason: 'bad-signature' });
        },
      ),
    );
  });
});

describe('forwarded-identity properties', () => {
  beforeEach(() => {
    resetForwardedIdentityNonceCacheForTests();
  });

  const optionalFieldArb = fc.option(
    fc.string({ minLength: 1, maxLength: 24 }).filter((s) => !s.includes('|')),
    { nil: undefined },
  );

  const identityArb: fc.Arbitrary<ForwardedIdentity> = fc.record({
    userId: fc.string({ minLength: 1, maxLength: 24 }).filter((s) => !s.includes('|')),
    role: optionalFieldArb,
    orgId: optionalFieldArb,
    orgName: optionalFieldArb,
    shareLevel: optionalFieldArb,
    onBehalfOfThread: optionalFieldArb,
  });

  test('valid signature verifies once within skew window and rejects exact replay', () => {
    fc.assert(
      fc.property(
        identityArb,
        secretArb,
        fc.integer({ min: 1_000_000, max: 2_000_000_000 }),
        fc.integer({ min: -59_000, max: 59_000 }),
        (identity, secret, ts, skew) => {
          resetForwardedIdentityNonceCacheForTests();
          const signed = signForwardedIdentity(identity, secret, ts);
          const now = ts + skew;

          expect(
            verifyForwardedIdentity(
              identity,
              secret,
              signed.signature,
              signed.timestamp,
              signed.nonce,
              now,
            ),
          ).toBe(true);

          // Exact replay with same nonce MUST be rejected.
          expect(
            verifyForwardedIdentity(
              identity,
              secret,
              signed.signature,
              signed.timestamp,
              signed.nonce,
              now,
            ),
          ).toBe(false);
        },
      ),
    );
  });

  test('rejects signatures outside the skew window or with tampered userId', () => {
    fc.assert(
      fc.property(
        identityArb,
        secretArb,
        fc.integer({ min: 1_000_000, max: 2_000_000_000 }),
        fc.integer({ min: 60_001, max: 1_000_000 }),
        fc.boolean(),
        (identity, secret, ts, excessSkew, future) => {
          resetForwardedIdentityNonceCacheForTests();
          const signed = signForwardedIdentity(identity, secret, ts);
          const now = future ? ts + excessSkew : ts - excessSkew;

          expect(
            verifyForwardedIdentity(
              identity,
              secret,
              signed.signature,
              signed.timestamp,
              signed.nonce,
              now,
            ),
          ).toBe(false);

          // Tampered userId within valid skew -> rejected.
          expect(
            verifyForwardedIdentity(
              { ...identity, userId: `${identity.userId}_impersonated` },
              secret,
              signed.signature,
              signed.timestamp,
              signed.nonce,
              ts,
            ),
          ).toBe(false);
        },
      ),
    );
  });
});

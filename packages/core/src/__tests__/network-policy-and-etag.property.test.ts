import { describe, expect, test } from 'bun:test';

import * as fc from 'fast-check';

import {
  canEnforceNetworkPolicy,
  codexNetworkPolicyOverrides,
  writableNetworkSandboxSettings,
} from '../agents/network-policy.js';
import {
  createResponseCache,
  credentialFingerprint,
  responseKey,
  type CachedAnswer,
} from '../github-api/response-cache.js';

describe('agents/network-policy properties', () => {
  const hostArb = fc.stringMatching(/^[a-z0-9-]{1,12}\.[a-z]{2,6}$/);

  test('fails closed on unknown providers and non-empty allow-lists on codex', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 20 }).filter((p) => p !== 'claude' && p !== 'codex'),
        fc.array(hostArb, { maxLength: 5 }),
        (provider, allow) => {
          expect(canEnforceNetworkPolicy(provider, { allow }).ok).toBe(false);
        },
      ),
    );

    fc.assert(
      fc.property(fc.array(hostArb, { minLength: 1, maxLength: 5 }), (allow) => {
        expect(canEnforceNetworkPolicy('claude', { allow }).ok).toBe(true);
        expect(canEnforceNetworkPolicy('codex', { allow }).ok).toBe(false);
        expect(() => codexNetworkPolicyOverrides({ allow })).toThrow();
      }),
    );
  });

  test('writableNetworkSandboxSettings always enforces strictAllowlist and refuses unsandboxed commands', () => {
    fc.assert(
      fc.property(
        fc.array(hostArb, { maxLength: 6 }),
        fc.constantFrom<'seccomp' | 'socket-denylist'>('seccomp', 'socket-denylist'),
        fc.integer({ min: 0, max: 65535 }),
        (allow, mode, uid) => {
          const settings = writableNetworkSandboxSettings('/repo', mode, uid, { allow });
          expect(settings?.enabled).toBe(true);
          expect(settings?.failIfUnavailable).toBe(true);
          expect(settings?.allowUnsandboxedCommands).toBe(false);
          expect(settings?.network?.strictAllowlist).toBe(true);
          expect(settings?.network?.allowedDomains).toEqual(allow);
        },
      ),
    );
  });
});

describe('github-api/response-cache properties', () => {
  test('a response key isolates distinct tokens and never exposes the raw token', () => {
    const tokenArb = fc.string({ minLength: 12, maxLength: 64 });
    const pathArb = fc.stringMatching(/^\/repos\/[a-z0-9_-]{1,12}\/[a-z0-9_-]{1,12}$/);

    fc.assert(
      fc.property(tokenArb, tokenArb, pathArb, (t1, t2, path) => {
        const k1 = responseKey(credentialFingerprint(t1), '', path);
        const k2 = responseKey(credentialFingerprint(t2), '', path);
        expect(k1.includes(t1)).toBe(false);
        expect(k1.endsWith(` ${path}`)).toBe(true);
        if (t1 !== t2) {
          expect(k1).not.toBe(k2);
        }
      }),
    );
  });

  test('the cache never stores bodies > maxBody and respects its maxEntries LRU bound', () => {
    type Op =
      | { kind: 'set'; key: string; bodyLen: number; etag: string }
      | { kind: 'get'; key: string };

    const keyArb = fc.constantFrom('k1', 'k2', 'k3', 'k4', 'k5', 'k6');
    const opArb: fc.Arbitrary<Op> = fc.oneof(
      fc.record({
        kind: fc.constant<'set'>('set'),
        key: keyArb,
        bodyLen: fc.integer({ min: 0, max: 30 }),
        etag: fc.string({ minLength: 1, maxLength: 8 }),
      }),
      fc.record({ kind: fc.constant<'get'>('get'), key: keyArb }),
    );

    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 4 }),
        fc.integer({ min: 5, max: 20 }),
        fc.array(opArb, { maxLength: 40 }),
        (maxEntries, maxBody, ops) => {
          const cache = createResponseCache(maxEntries, maxBody);
          const model = new Map<string, CachedAnswer>();

          for (const op of ops) {
            if (op.kind === 'get') {
              const got = cache.get(op.key);
              const expected = model.get(op.key);
              expect(got).toEqual(expected);
              if (expected) {
                model.delete(op.key);
                model.set(op.key, expected);
              }
            } else {
              const answer: CachedAnswer = {
                etag: op.etag,
                status: 200,
                body: new ArrayBuffer(op.bodyLen),
                contentType: 'application/json',
                link: null,
                confirmedAt: 0,
              };
              cache.set(op.key, answer);
              if (answer.body.byteLength > maxBody) {
                model.delete(op.key);
              } else {
                model.delete(op.key);
                model.set(op.key, answer);
                while (model.size > maxEntries) {
                  const oldest = model.keys().next().value;
                  if (oldest === undefined) break;
                  model.delete(oldest);
                }
              }
            }
          }

          for (const k of ['k1', 'k2', 'k3', 'k4', 'k5', 'k6']) {
            expect(cache.get(k)).toEqual(model.get(k));
          }
        },
      ),
    );
  });
});

import { describe, expect, test } from 'bun:test';

import * as fc from 'fast-check';

import { validateRemoteOrigin } from '../endpoint-policy.js';
import { parseClientRoute } from '../route-parser.js';
import { createCircuitBreakerStore } from '../stores/circuit-breaker.js';

describe('route-parser properties', () => {
  const segmentArb = fc.oneof(
    fc.constantFrom(
      'projects',
      'threads',
      'settings',
      'preferences',
      'inbox',
      'automations',
      'kanban',
      'analytics',
      'artifacts',
      'factory',
      'designs',
      'workflows',
      'scratch',
      'new',
      'external',
      'claude',
    ),
    fc.stringMatching(/^[a-zA-Z0-9_-]{1,16}$/),
  );

  const pathnameArb = fc.oneof(
    fc.string({ maxLength: 60 }),
    fc.array(segmentArb, { maxLength: 6 }).map((parts) => `/${parts.join('/')}`),
  );

  test('parseClientRoute never throws and maintains structural route invariants', () => {
    fc.assert(
      fc.property(pathnameArb, (pathname) => {
        const parsed = parseClientRoute(pathname);
        // `inboxAutomations` is always paired with `inbox`.
        if (parsed.inboxAutomations) {
          expect(parsed.inbox).toBe(true);
        }
        // `workflowsProjectId` is always paired with the same `projectId`.
        if (parsed.workflowsProjectId !== null) {
          expect(parsed.projectId).toBe(parsed.workflowsProjectId);
        }
        // `designId` and `designsList` are mutually exclusive and require `projectId`.
        if (parsed.designId !== null) {
          expect(parsed.projectId).not.toBeNull();
          expect(parsed.designsList).toBe(false);
        }
        if (parsed.designsList) {
          expect(parsed.projectId).not.toBeNull();
        }
      }),
    );
  });

  test('known static top-level segments are never misclassified as orgSlug', () => {
    const staticRoots = [
      'projects',
      'settings',
      'preferences',
      'inbox',
      'list',
      'kanban',
      'analytics',
      'artifacts',
      'factory',
      'grid',
      'threads',
      'new',
      'scratch',
      'external',
    ];
    fc.assert(
      fc.property(
        fc.constantFrom(...staticRoots),
        fc.array(segmentArb, { maxLength: 3 }),
        (root, rest) => {
          const parsed = parseClientRoute(`/${[root, ...rest].join('/')}`);
          expect(parsed.orgSlug).toBeNull();
        },
      ),
    );
  });
});

describe('endpoint-policy properties', () => {
  test('validateRemoteOrigin only accepts http/https origins without credentials and respecting allowlist', () => {
    const schemeArb = fc.constantFrom('http:', 'https:', 'javascript:', 'file:', 'data:', 'ws:');
    const hostArb = fc.stringMatching(/^[a-z0-9-]{1,12}\.[a-z]{2,6}$/);
    const credArb = fc.option(fc.stringMatching(/^[a-z0-9]{1,8}$/), { nil: undefined });

    fc.assert(
      fc.property(
        schemeArb,
        hostArb,
        credArb,
        fc.boolean(),
        (scheme, host, user, enforceAllowlist) => {
          const auth = user ? `${user}:pass@` : '';
          const raw = `${scheme}//${auth}${host}/some/path?x=1`;
          const allowedOrigin = `https://${host}`;
          const allowlist = enforceAllowlist ? [allowedOrigin] : [];

          const result = validateRemoteOrigin(raw, allowlist);
          if (result !== null) {
            expect(result.startsWith('http://') || result.startsWith('https://')).toBe(true);
            expect(result.includes('@')).toBe(false);
            if (enforceAllowlist) {
              expect(allowlist).toContain(result);
            }
          }
          if (scheme !== 'http:' && scheme !== 'https:') {
            expect(result).toBeNull();
          }
          if (user) {
            expect(result).toBeNull();
          }
        },
      ),
    );
  });

  test('validateRemoteOrigin never throws on arbitrary strings', () => {
    fc.assert(
      fc.property(fc.option(fc.string({ maxLength: 100 }), { nil: undefined }), (raw) => {
        const result = validateRemoteOrigin(raw, ['https://allowed.example.com']);
        expect(result === null || result === 'https://allowed.example.com').toBe(true);
      }),
    );
  });
});

describe('circuit-breaker properties', () => {
  type Action = 'fail' | 'succeed' | 'retry';

  test('maintains state and counter invariants across arbitrary action sequences', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 5 }),
        fc.boolean(),
        fc.array(fc.constantFrom<Action>('fail', 'succeed', 'retry'), { maxLength: 25 }),
        async (failureThreshold, probeReachable, actions) => {
          let nextTimerId = 1;
          const activeTimers = new Map<number, () => void>();

          const store = createCircuitBreakerStore<number>({
            failureThreshold,
            cooldownMs: 1_000,
            probe: async () => probeReachable,
            setTimer: (cb) => {
              const id = nextTimerId++;
              activeTimers.set(id, cb);
              return id;
            },
            clearTimer: (id) => {
              activeTimers.delete(id);
            },
          });

          for (const action of actions) {
            if (action === 'fail') {
              store.getState().recordFailure();
              await Promise.resolve();
              await Promise.resolve();
            } else if (action === 'succeed') {
              store.getState().recordSuccess();
              expect(store.getState().state).toBe('closed');
              expect(store.getState().failureCount).toBe(0);
              expect(store.getState().cooldownTimer).toBeNull();
            } else {
              await store.getState().retryNow();
            }

            const snap = store.getState();
            expect(['closed', 'open', 'half-open']).toContain(snap.state);
            expect(snap.failureCount).toBeGreaterThanOrEqual(0);
            if (snap.state === 'closed') {
              expect(snap.cooldownTimer).toBeNull();
            }
            if (snap.state === 'open') {
              expect(snap.cooldownTimer).not.toBeNull();
            }
          }

          store.dispose();
          expect(activeTimers.size).toBe(0);
        },
      ),
      { numRuns: 50 },
    );
  });
});

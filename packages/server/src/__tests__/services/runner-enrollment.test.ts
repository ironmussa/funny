/**
 * Tests for device-link runner enrollment — the service logic and the HTTP
 * routes, plus the forwarded-identity delivery regression.
 *
 * Without the fix the dishonest classic flow forced operators to hand-carry a
 * shared secret; device-link instead delivers it (and the bearer) only after a
 * logged-in user approves the runner. These tests pin that contract:
 *   - start issues a code + token; poll stays pending until approved
 *   - approve binds the runner to the approver and is single-use
 *   - poll delivers credentials exactly once, then the enrollment is consumed
 *   - security H1: the delivered key is the runner's OWN derived forwarding key,
 *     never the deployment-wide RUNNER_AUTH_SECRET; it round-trips with what the
 *     server sink signs for that runner and does NOT verify for another runner
 */

// Must be set before the service/routes read it (root of the per-runner keys).
process.env.RUNNER_AUTH_SECRET = 'test-shared-secret';

import { describe, test, expect, beforeAll, beforeEach, spyOn } from 'bun:test';

import {
  signForwardedIdentity,
  verifyForwardedIdentity,
  resetForwardedIdentityNonceCacheForTests,
} from '@funny/shared/auth/forwarded-identity';
import { deriveRunnerForwardingKey } from '@funny/shared/auth/runner-keys';

import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { seedUser } from '../helpers/test-db.js';

/**
 * The user side of enrollment (lookup, approval, listing) is served by the
 * `runners` tRPC procedures; the runner side (start, poll) stays REST.
 */
const trpc = (t: TestApp, userId: string, procedure: string, input?: unknown, mutation = false) =>
  t.app.request(
    mutation
      ? `/api/trpc/runners.${procedure}`
      : `/api/trpc/runners.${procedure}${
          input === undefined ? '' : `?input=${encodeURIComponent(JSON.stringify(input))}`
        }`,
    {
      method: mutation ? 'POST' : 'GET',
      headers: { 'X-Test-User-Id': userId, 'Content-Type': 'application/json' },
      body: mutation ? JSON.stringify(input) : undefined,
    },
  );

describe('Runner Enrollment (device-link)', () => {
  let t: TestApp;
  let enroll: typeof import('../../services/runner-enrollment-service.js');

  beforeAll(async () => {
    t = await createTestApp();
    enroll = await import('../../services/runner-enrollment-service.js');
  });

  beforeEach(() => {
    t.cleanup();
    for (const id of ['user-1', 'user-2', 'user-approver']) seedUser(t.db, id);
  });

  // ── Service ────────────────────────────────────────────

  describe('service', () => {
    test('startEnrollment issues a user code and poll token; poll is pending', async () => {
      const started = await enroll.startEnrollment({
        hostname: 'box.local',
        os: 'linux',
        ip: '10.0.0.1',
      });
      expect(started.userCode).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      expect(started.pollToken).toMatch(/^rpt_/);
      expect(started.expiresIn).toBeGreaterThan(0);

      const poll = await enroll.pollByToken(started.pollToken);
      expect(poll.status).toBe('pending');
    });

    test('getByUserCode returns metadata for a pending enrollment', async () => {
      const started = await enroll.startEnrollment({
        hostname: 'box.local',
        os: 'darwin',
        ip: '10.0.0.2',
      });
      const info = await enroll.getByUserCode(started.userCode, 'user-1');
      expect(info).toMatchObject({ hostname: 'box.local', os: 'darwin', ip: '10.0.0.2' });
    });

    test('approve binds a runner to the approver and poll delivers creds once', async () => {
      const started = await enroll.startEnrollment({
        hostname: 'box.local',
        os: 'linux',
        ip: '10.0.0.3',
      });

      const result = await enroll.approve(started.userCode, 'user-approver');
      expect(result.ok).toBe(true);

      // The runner is now owned by the approver.
      const runners = await trpc(t, 'user-approver', 'list');
      const body = (await runners.json()).result.data;
      expect(body.runners).toHaveLength(1);
      expect(body.runners[0].hostname).toBe('box.local');

      // The staged credential is not readable in the database (audit N10).
      const staged = t.db.select().from(t.schema.runnerEnrollments).all();
      expect(staged[0].runnerTokenEnc).toMatch(/^v1:/);

      // First poll after approval delivers the credentials + secret.
      const poll1 = await enroll.pollByToken(started.pollToken);
      expect(poll1.status).toBe('approved');
      if (poll1.status === 'approved') {
        expect(poll1.token).toMatch(/^runner_/);
        // Security H1: never the root secret — the runner's own derived key.
        expect(poll1.forwardingKey).not.toBe('test-shared-secret');
        expect(JSON.stringify(poll1)).not.toContain('test-shared-secret');
        expect(poll1.forwardingKey).toBe(
          deriveRunnerForwardingKey('test-shared-secret', poll1.runnerId),
        );
        expect(poll1.ownerUserId).toBe('user-approver');
      }

      // Second poll must NOT re-issue (consumed).
      const poll2 = await enroll.pollByToken(started.pollToken);
      expect(poll2.status).toBe('invalid');
      const [collected] = t.db.select().from(t.schema.runnerEnrollments).all();
      expect(collected.runnerTokenEnc).toBeNull();
    });

    test('two approvals at once register one runner', async () => {
      const started = await enroll.startEnrollment({ hostname: 'twice', os: 'linux', ip: '' });

      const results = await Promise.all([
        enroll.approve(started.userCode, 'user-1'),
        enroll.approve(started.userCode, 'user-2'),
      ]);

      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, reason: 'already_approved' }]);
      const runners = t.db.select().from(t.schema.runners).all();
      expect(runners.filter((r) => r.hostname === 'twice')).toHaveLength(1);
    });

    test('a failed approval gives the code back so it can be approved again', async () => {
      const rm = await import('../../services/runner-manager.js');
      const started = await enroll.startEnrollment({ hostname: 'flaky', os: 'linux', ip: '' });
      const failing = spyOn(rm, 'registerRunner').mockRejectedValueOnce(new Error('db down'));
      try {
        await expect(enroll.approve(started.userCode, 'user-1')).rejects.toThrow('db down');
      } finally {
        failing.mockRestore();
      }

      expect((await enroll.approve(started.userCode, 'user-1')).ok).toBe(true);
      expect((await enroll.pollByToken(started.pollToken)).status).toBe('approved');
    });

    test('credentials are not handed out once the approver is banned', async () => {
      const started = await enroll.startEnrollment({ hostname: 'h', os: 'linux', ip: '' });
      expect((await enroll.approve(started.userCode, 'user-1')).ok).toBe(true);
      t.db.update(t.schema.user).set({ banned: true }).run();
      expect(await enroll.pollByToken(started.pollToken)).toEqual({ status: 'invalid' });
    });

    test('two polls at once deliver the credentials to only one of them', async () => {
      const started = await enroll.startEnrollment({ hostname: 'h', os: 'linux', ip: '' });
      await enroll.approve(started.userCode, 'user-1');

      const polls = await Promise.all([
        enroll.pollByToken(started.pollToken),
        enroll.pollByToken(started.pollToken),
      ]);
      expect(polls.map((p) => p.status).sort()).toEqual(['approved', 'invalid']);
    });

    test('approving an unknown code fails; a code cannot be approved twice', async () => {
      const miss = await enroll.approve('ZZZZ-ZZZZ', 'user-1');
      expect(miss).toEqual({ ok: false, reason: 'not_found' });

      const started = await enroll.startEnrollment({
        hostname: 'h',
        os: 'linux',
        ip: '',
      });
      const first = await enroll.approve(started.userCode, 'user-1');
      expect(first.ok).toBe(true);
      const second = await enroll.approve(started.userCode, 'user-1');
      expect(second).toEqual({ ok: false, reason: 'already_approved' });
    });

    test('after 10 wrong codes a user can neither look up nor approve a real one', async () => {
      const started = await enroll.startEnrollment({ hostname: 'h', os: 'linux', ip: '' });
      for (let i = 0; i < 5; i++) {
        expect(await enroll.getByUserCode(`ZZZZ-ZZZ${i + 2}`, 'guesser')).toBeNull();
        expect(await enroll.approve(`YYYY-YYY${i + 2}`, 'guesser')).toEqual({
          ok: false,
          reason: 'not_found',
        });
      }
      expect(enroll.enrollmentLocked('guesser')).toBe(true);
      expect(await enroll.approve(started.userCode, 'guesser')).toEqual({
        ok: false,
        reason: 'locked',
      });
      // Another user is not locked out by the guesser.
      expect((await enroll.approve(started.userCode, 'owner')).ok).toBe(true);
    });

    // CodeRabbit on PR #666: the limit was checked before the first await and
    // the miss counted after it, so parallel guesses all passed the check.
    test('a burst of parallel wrong codes cannot pass the limit', async () => {
      for (let i = 0; i < 9; i++) {
        expect(await enroll.getByUserCode(`ZZZZ-ZZ${i + 22}`, 'burst')).toBeNull();
      }
      const burst = await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          i % 2 === 0
            ? enroll.getByUserCode(`WWWW-WW${i + 22}`, 'burst')
            : enroll.approve(`XXXX-XX${i + 22}`, 'burst'),
        ),
      );
      const locked = burst.filter(
        (result) =>
          result === 'locked' ||
          (result !== null && 'reason' in result && result.reason === 'locked'),
      );
      // One more code may be tried (the tenth); every other one is refused.
      expect(locked).toHaveLength(5);
      expect(enroll.enrollmentLocked('burst')).toBe(true);
    });

    test('an invalid poll token is rejected', async () => {
      const poll = await enroll.pollByToken('rpt_does-not-exist');
      expect(poll.status).toBe('invalid');
    });

    test('delivered forwardingKey round-trips with the per-runner signature only', async () => {
      resetForwardedIdentityNonceCacheForTests();
      const started = await enroll.startEnrollment({ hostname: 'h', os: 'linux', ip: '' });
      await enroll.approve(started.userCode, 'user-1');
      const poll = await enroll.pollByToken(started.pollToken);
      expect(poll.status).toBe('approved');
      if (poll.status !== 'approved') return;

      // The server sink signs proxied identity with THIS runner's derived key;
      // the runner verifies with the delivered one. They must match.
      const identity = { userId: 'user-1', role: 'user', orgId: null, orgName: null };
      const sig = signForwardedIdentity(
        identity,
        deriveRunnerForwardingKey(process.env.RUNNER_AUTH_SECRET!, poll.runnerId),
      );
      const ok = verifyForwardedIdentity(
        identity,
        poll.forwardingKey,
        sig.signature,
        sig.timestamp,
        sig.nonce,
      );
      expect(ok).toBe(true);

      // A signature minted with this runner's key must not verify on another
      // runner (and vice versa): the key is per-runner.
      const otherKey = deriveRunnerForwardingKey(process.env.RUNNER_AUTH_SECRET!, 'other-runner');
      const forged = signForwardedIdentity({ ...identity, userId: 'admin' }, poll.forwardingKey);
      expect(
        verifyForwardedIdentity(
          { ...identity, userId: 'admin' },
          otherKey,
          forged.signature,
          forged.timestamp,
          forged.nonce,
        ),
      ).toBe(false);
    });
  });

  // ── Routes ─────────────────────────────────────────────

  describe('routes', () => {
    test('POST /enroll/start → 201 with code + token', async () => {
      const res = await t.requestAs('anon').post('/api/runners/enroll/start', {
        hostname: 'box.local',
        os: 'linux',
      });
      expect(res.status).toBe(201);
      const body = await res.json();
      expect(body.userCode).toBeTruthy();
      expect(body.pollToken).toBeTruthy();
    });

    test('POST /enroll/start → 400 when fields missing', async () => {
      const res = await t.requestAs('anon').post('/api/runners/enroll/start', { hostname: 'x' });
      expect(res.status).toBe(400);
    });

    test('full flow: start → metadata → approve → poll delivers creds', async () => {
      const start = await t
        .requestAs('anon')
        .post('/api/runners/enroll/start', { hostname: 'box.local', os: 'linux' });
      const { userCode, pollToken } = await start.json();

      // Pending before approval.
      const pendingPoll = await t.requestAs('anon').post('/api/runners/enroll/poll', { pollToken });
      expect((await pendingPoll.json()).status).toBe('pending');

      // Metadata lookup (authenticated).
      const meta = await trpc(t, 'user-1', 'enrollment', { userCode });
      expect(meta.status).toBe(200);
      expect((await meta.json()).result.data.hostname).toBe('box.local');

      // Approve (authenticated).
      const approve = await trpc(t, 'user-1', 'approveEnrollment', { userCode }, true);
      expect(approve.status).toBe(200);

      // Poll now delivers credentials.
      const poll = await t.requestAs('anon').post('/api/runners/enroll/poll', { pollToken });
      const pollBody = await poll.json();
      expect(pollBody.status).toBe('approved');
      expect(pollBody.token).toMatch(/^runner_/);
      // Security H1: the wire response never carries the root secret.
      expect(JSON.stringify(pollBody)).not.toContain('test-shared-secret');
      expect(pollBody.forwardedSecret).toBeUndefined();
      expect(pollBody.forwardingKey).toBe(
        deriveRunnerForwardingKey('test-shared-secret', pollBody.runnerId),
      );
      expect(pollBody.ownerUserId).toBe('user-1');
    });

    test('POST /enroll/poll → 404 for unknown token', async () => {
      const res = await t
        .requestAs('anon')
        .post('/api/runners/enroll/poll', { pollToken: 'rpt_nope' });
      expect(res.status).toBe(404);
    });

    test('runners.enrollment → 404 for unknown code', async () => {
      const res = await trpc(t, 'user-1', 'enrollment', { userCode: 'ZZZZ-ZZZZ' });
      expect(res.status).toBe(404);
    });

    test('runners.enrollment → 429 once the caller tried too many wrong codes', async () => {
      for (let i = 0; i < 10; i++) {
        const miss = await trpc(t, 'user-429', 'enrollment', { userCode: `ZZZZ-ZZ${i + 22}` });
        expect(miss.status).toBe(404);
      }
      const locked = await trpc(t, 'user-429', 'enrollment', { userCode: 'ZZZZ-ZZZZ' });
      expect(locked.status).toBe(429);
    });

    test('runners.approveEnrollment → 409 when already approved', async () => {
      const start = await t
        .requestAs('anon')
        .post('/api/runners/enroll/start', { hostname: 'box.local', os: 'linux' });
      const { userCode } = await start.json();
      await trpc(t, 'user-1', 'approveEnrollment', { userCode }, true);
      const again = await trpc(t, 'user-1', 'approveEnrollment', { userCode }, true);
      expect(again.status).toBe(409);
    });
  });
});

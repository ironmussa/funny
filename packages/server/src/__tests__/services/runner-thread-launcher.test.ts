/**
 * `startThreadOnRunner` — the single path that creates a thread on a user's
 * runner (interactive threads and automations). Runs against the real runner
 * resolution with fake transport/presence ports.
 */
import { describe, test, expect, beforeAll, beforeEach } from 'bun:test';

process.env.RUNNER_AUTH_SECRET = 'test-secret';

import {
  NONCE_HEADER,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  verifyForwardedIdentity,
} from '@funny/shared/auth/forwarded-identity';
import { deriveRunnerForwardingKey } from '@funny/shared/auth/runner-keys';

import type { RunnerPresencePort, RunnerRequest } from '../../services/runner-ports.js';
import { startThreadOnRunner } from '../../services/runner-thread-launcher.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import {
  seedProject,
  seedProjectMember,
  seedRunner,
  seedRunnerProjectAssignment,
} from '../helpers/test-db.js';

const RUNNER_OWNER: Record<string, string> = { 'r-alice': 'alice', 'r-bob': 'bob' };

function ports(online: string[]) {
  const sent: Array<{ runnerId: string; request: RunnerRequest }> = [];
  const presence: RunnerPresencePort = {
    isAvailable: async (id) => online.includes(id),
    userHasAvailableRunner: async (uid) => online.some((id) => RUNNER_OWNER[id] === uid),
    userIdForRunner: async (id) => RUNNER_OWNER[id] ?? null,
    availableRunnerCount: async () => online.length,
  };
  const requests = {
    isAvailable: async (id: string) => online.includes(id),
    request: async (runnerId: string, request: RunnerRequest) => {
      sent.push({ runnerId, request });
      return { status: 201, headers: {}, body: JSON.stringify({ id: 't-new', title: 'T' }) };
    },
  };
  return { sent, ports: { requests, presence } };
}

const input = (userId: string) => ({
  userId,
  projectId: 'p1',
  body: { projectId: 'p1', prompt: 'hi', source: 'automation' },
});

describe('startThreadOnRunner', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(() => {
    t.cleanup();
    seedProject(t.db, { id: 'p1', userId: 'alice', path: '/repo' });
    seedProjectMember(t.db, { projectId: 'p1', userId: 'bob' });
    seedRunner(t.db, { id: 'r-alice', userId: 'alice', token: 'tok-a' });
    seedRunner(t.db, { id: 'r-bob', userId: 'bob', token: 'tok-b' });
    seedRunnerProjectAssignment(t.db, { runnerId: 'r-alice', projectId: 'p1' });
    seedRunnerProjectAssignment(t.db, { runnerId: 'r-bob', projectId: 'p1' });
  });

  test("dispatches to the user's own runner", async () => {
    const { sent, ports: p } = ports(['r-alice', 'r-bob']);

    const result = await startThreadOnRunner(input('bob'), p);

    expect(result._unsafeUnwrap().runnerId).toBe('r-bob');
    expect(sent.map((s) => s.runnerId)).toEqual(['r-bob']);
  });

  test("never falls back to another user's runner when the owner's is offline", async () => {
    const { sent, ports: p } = ports(['r-alice']); // bob's runner is down

    const result = await startThreadOnRunner(input('bob'), p);

    expect(result._unsafeUnwrapErr().kind).toBe('runner-unavailable');
    expect(sent).toEqual([]);
  });

  // Security audit 2026-12-21: having a runner and seeing the project was enough.
  test('a viewer or a former member of the project starts nothing in it', async () => {
    const { sent, ports: p } = ports(['r-bob']);
    t.db.update(t.schema.projectMembers).set({ role: 'viewer' }).run();
    expect((await startThreadOnRunner(input('bob'), p))._unsafeUnwrapErr().status).toBe(403);
    t.db.delete(t.schema.projectMembers).run();
    expect((await startThreadOnRunner(input('bob'), p))._unsafeUnwrapErr().status).toBe(404);
    expect(sent).toEqual([]);
  });

  test("signs the forwarded identity for the thread's owner", async () => {
    const { sent, ports: p } = ports(['r-alice']);

    await startThreadOnRunner(input('alice'), p);

    const h = sent[0].request.headers;
    expect(h['X-Forwarded-User']).toBe('alice');
    const valid = verifyForwardedIdentity(
      { userId: 'alice', role: 'user', orgId: null, orgName: null },
      deriveRunnerForwardingKey('test-secret', sent[0].runnerId),
      h[SIGNATURE_HEADER],
      h[TIMESTAMP_HEADER],
      h[NONCE_HEADER],
    );
    expect(valid).toBe(true);
  });

  // openspec agent-tool-policy: the runner ignores `allowedTools` /
  // `disallowedTools` at the top of a body (a browser's), so a creator on the
  // server sends its restriction as `toolOverride`. No creator names a policy:
  // the runner stores the owner's Default.
  test("a creator's tool lists reach the runner as toolOverride, and no policy is named", async () => {
    const { sent, ports: p } = ports(['r-alice']);

    await startThreadOnRunner(
      {
        userId: 'alice',
        body: {
          projectId: 'p1',
          prompt: 'hi',
          source: 'automation',
          disallowedTools: ['Edit', 'Write', 'Bash', 'NotebookEdit'],
        },
      },
      p,
    );

    const body = JSON.parse(String(sent[0].request.body));
    expect(body.toolOverride).toEqual({
      disallowedTools: ['Edit', 'Write', 'Bash', 'NotebookEdit'],
    });
    expect(body.disallowedTools).toBeUndefined();
    expect(body.allowedTools).toBeUndefined();
    expect(body.toolPolicy).toBeUndefined();
  });

  test('surfaces a runner error with its status and message', async () => {
    const { ports: p } = ports(['r-alice']);
    p.requests.request = async () => ({
      status: 400,
      headers: {},
      body: JSON.stringify({ error: 'bad prompt' }),
    });

    const error = (await startThreadOnRunner(input('alice'), p))._unsafeUnwrapErr();

    expect(error).toEqual({ kind: 'runner-error', status: 400, message: 'bad prompt' });
  });
});

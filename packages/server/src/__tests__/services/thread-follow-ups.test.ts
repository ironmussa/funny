/**
 * What a sender learns when a follow-up fails, against the real runner
 * resolution: whether the runner answered, and the reason it named, which the
 * factory's run wake uses to stop asking a thread whose worktree is gone.
 */
import { beforeEach, expect, test } from 'bun:test';

process.env.RUNNER_AUTH_SECRET = 'test-secret';
process.env.BETTER_AUTH_SECRET = 'test-auth-secret';

const { RunnerGrpcSessionRegistry } = await import('../../services/grpc/session-registry.js');
const { resetRunnerScopeCache } = await import('../../services/runner-scope.js');
const { postThreadFollowUp } = await import('../../services/thread-follow-ups.js');
const { FakeRunnerRequestPort } = await import('../helpers/runner-port-fakes.js');
const { createTestDb, seedProject, seedRunner, seedThread } = await import('../helpers/test-db.js');

let presence: InstanceType<typeof RunnerGrpcSessionRegistry>;
let requests: InstanceType<typeof FakeRunnerRequestPort>;

beforeEach(async () => {
  presence = new RunnerGrpcSessionRegistry({ heartbeatTimeoutMs: 10_000 });
  requests = new FakeRunnerRequestPort();
  resetRunnerScopeCache();
  const testDb = createTestDb();
  const { setConnection } = await import('../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  seedProject(testDb.db, { id: 'p1', userId: 'alice', path: '/srv/p1' });
  seedThread(testDb.db, { id: 't1', projectId: 'p1', userId: 'alice', mode: 'worktree' });
  seedRunner(testDb.db, { id: 'r1', userId: 'alice', token: 'tok', hostname: 'r1', httpUrl: null });
});

const post = async () =>
  (
    await postThreadFollowUp({ requests, presence }, 'alice', 't1', { content: 'hi' }, null)
  )._unsafeUnwrapErr();

test("the runner's refusal keeps the reason it named", async () => {
  presence.activate('r1', { invalidate: () => {} }, 'alice');
  requests.available.add('r1');
  requests.response = {
    status: 409,
    headers: {},
    body: JSON.stringify({ error: 'The worktree is gone', code: 'worktree-missing' }),
    bodyEncoding: 'utf8',
  };
  expect(await post()).toMatchObject({ answered: true, code: 'worktree-missing' });
});

test('an offline runner names no reason, so the sender may try again', async () => {
  const error = await post();
  expect(error.answered).toBe(false);
  expect(error.code).toBeUndefined();
});

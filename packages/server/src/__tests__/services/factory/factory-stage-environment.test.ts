/**
 * The limits a stage of `.funny/factory.yaml` sets (`network`, `secrets`) reach
 * the threads of its run: the launched one, each later step on it, and a run
 * that resumes. Through the flow runs and the database, not a step on its own.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { eq } from 'drizzle-orm';
import { ok, okAsync } from 'neverthrow';

import type { FactoryLaunchBody } from '../../../services/factory/engine/factory-action-provider/shared.js';
import { createFactoryFlowRuns } from '../../../services/factory/engine/factory-flow-runs.js';
import { loadStageEnvironments } from '../../../services/factory/engine/factory-stage-environment.js';
import { loadFactoryFlow } from '../../../services/factory/flow/factory-flow.js';
import type { FactoryGithubPort } from '../../../services/factory/github/factory-github.js';
import type { FactoryRepoReader } from '../../../services/factory/host/index.js';
import { createFactoryRunsRepository } from '../../../services/factory/runs/factory-runs.js';
import {
  createFactorySettingsService,
  listEnabledFactories,
} from '../../../services/factory/settings/factory-settings.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

const FLOW = `
name: two-steps
nodes:
  - id: implement
    spawn_agent: { prompt: implement it }
  - id: polish
    depends_on: [implement]
    spawn_agent: { prompt: polish it }
`;

/** `polish` fails once, so its fix step runs. */
const RETRY_FLOW = `
name: two-steps
nodes:
  - id: implement
    spawn_agent: { prompt: implement it }
  - id: polish
    depends_on: [implement]
    spawn_agent: { prompt: polish it }
    retry:
      max_attempts: 2
      before_retry: { prompt: fix it }
`;

const DEFINITION = `
stages:
  implement:
    secrets: []
    network: { allow: [github.com] }
  polish:
    secrets: [NPM_TOKEN]
`;

let testDb: ReturnType<typeof createTestDb>;

const storedEnvironment = (threadId: string) =>
  testDb.db
    .select({ stored: testDb.schema.threads.stageEnvironment })
    .from(testDb.schema.threads)
    .where(eq(testDb.schema.threads.id, threadId))
    .get()?.stored ?? null;

/** Run the two-step flow over `definition`, on a runner that stores what it is sent (or not). */
async function runFlow(
  definition: string | null,
  runner: 'current' | 'old' = 'current',
  flow = FLOW,
) {
  const settings = createFactorySettingsService();
  const saved = await settings.save('alice', 'p1', {
    enabled: true,
    mode: 'automatic',
    label: 'ready',
    flowName: 'two-steps',
    maxConcurrent: 1,
  });
  saved._unsafeUnwrap();
  const [factory] = await listEnabledFactories();
  const runs = createFactoryRunsRepository();
  const started = (
    await runs.start({ factoryId: factory!.id, issueNumber: 1, issueTitle: 'An issue' })
  )._unsafeUnwrap();
  const run = (await runs.get(started.id))._unsafeUnwrap()!;

  // SAFETY: the flow calls only the methods below; the rest of the port is never reached.
  const github: FactoryGithubPort = {
    defaultBranch: () => okAsync('main'),
    defaultBranchHead: () => okAsync({ sha: 'base-1', branch: 'main' }),
    readFileAt: (_reader: FactoryRepoReader, path: string) =>
      okAsync(path === '.funny/factory.yaml' ? definition : null),
    branchAhead: () => okAsync(true),
    findPullRequest: () => okAsync(null),
    commentOnIssue: () => okAsync(undefined),
    pullRequests: {},
  } as never;

  const launched: string[] = [];
  const launchedWith: FactoryLaunchBody['stageEnvironment'][] = [];
  /** The environment on the thread when a follow-up reaches its runner. */
  const followedUpWith: (string | null)[] = [];
  const stopped: string[] = [];
  let turns = 0;
  const blocked: string[] = [];
  const flowRuns = createFactoryFlowRuns({
    runs,
    github,
    notify: async () => undefined,
    reportBlocked: async (_factoryId, reason) => {
      blocked.push(reason);
    },
    launch: async ({ userId, body }) => {
      // SAFETY: the factory's own launch body, typed as a creation payload by the port.
      const { stageEnvironment } = body as FactoryLaunchBody;
      const id = `t-${launched.length + 1}`;
      const now = new Date().toISOString();
      const kept = runner === 'current' && stageEnvironment;
      testDb.db
        .insert(testDb.schema.threads)
        .values({
          id,
          projectId: 'p1',
          userId,
          title: 'thread',
          mode: 'local',
          status: 'completed',
          source: 'factory',
          stageEnvironment: kept ? JSON.stringify(stageEnvironment) : null,
          createdAt: now,
          updatedAt: now,
        })
        .run();
      launched.push(id);
      launchedWith.push(stageEnvironment);
      return ok({ thread: { id }, threadId: id, runnerId: 'r' });
    },
    followUp: async (_userId, threadId) => {
      followedUpWith.push(storedEnvironment(threadId));
      return ok(undefined);
    },
    stopThreads: async (_userId, threadIds) => {
      stopped.push(...threadIds);
    },
    // The second turn fails: `polish`, which RETRY_FLOW fixes and tries again.
    waitThread: async () =>
      flow === RETRY_FLOW && ++turns === 2
        ? { status: 'failed' as const, output: 'red' }
        : { status: 'completed' as const, output: 'done' },
    loadFlow: (_job, context) =>
      loadFactoryFlow(
        'two-steps',
        {
          readDefaultBranchFile: async (path) =>
            okAsync(path === '.funny/workflows/two-steps.yml' ? flow : null),
        },
        context,
      ),
  });
  await flowRuns.start({
    factory: factory!,
    repo: 'o/r',
    mode: 'local',
    issue: { number: 1, title: 'An issue', url: 'https://github.com/o/r/issues/1', labels: [] },
    run,
  });
  const deadline = Date.now() + 5000;
  while (flowRuns.isActive(run.id) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  flowRuns.stopAll();
  return { launched, launchedWith, followedUpWith, stopped, blocked };
}

describe("a stage's limits reach the threads of its run", () => {
  beforeEach(async () => {
    testDb = createTestDb();
    const { setConnection } = await import('../../../db/index.js');
    setConnection({
      db: testDb.db,
      schema: testDb.schema,
      sqlite: testDb.sqlite,
      mode: 'sqlite',
      close: async () => testDb.sqlite.close(),
    });
    seedProject(testDb.db, { id: 'p1', userId: 'alice', name: 'Repo', path: '/tmp/repo' });
  });

  test('each step runs under its own stage, the first launch and the follow-up', async () => {
    const { launchedWith, followedUpWith, stopped } = await runFlow(DEFINITION);
    expect(launchedWith).toEqual([{ secrets: [], network: { allow: ['github.com'] } }]);
    expect(stopped).toEqual([]);
    // `implement` had no secret and one host; `polish` has one secret and any host.
    expect(followedUpWith).toEqual(['{"secrets":["NPM_TOKEN"]}']);
  });

  test('a step the file does not name keeps the limits of the thread it continues', async () => {
    const { followedUpWith } = await runFlow(DEFINITION.replace('polish:', 'other:'));
    expect(followedUpWith).toEqual(['{"secrets":[],"network":{"allow":["github.com"]}}']);
  });

  test("a retry's fix step has the limits of its node", async () => {
    const { followedUpWith } = await runFlow(DEFINITION, 'current', RETRY_FLOW);
    // `polish`, its fix step, `polish` again.
    expect(followedUpWith).toEqual(Array(3).fill('{"secrets":["NPM_TOKEN"]}'));
  });

  test('a factory without the file limits nothing', async () => {
    const { launchedWith, followedUpWith } = await runFlow(null);
    expect(launchedWith).toEqual([undefined]);
    expect(followedUpWith).toEqual([null]);
  });

  test('a runner that does not keep the limits is stopped, and the run says why', async () => {
    const { launched, followedUpWith, stopped } = await runFlow(DEFINITION, 'old');
    expect(launched).toEqual(['t-1']);
    expect(stopped).toEqual(['t-1']);
    expect(followedUpWith).toEqual([]);
  });

  test('a run that started without the file resumes without one added since', async () => {
    // SAFETY: only the reads of the definition are reached.
    const github = {
      defaultBranchHead: () => okAsync({ sha: 'new', branch: 'main' }),
      readFileAt: () => okAsync(DEFINITION),
    } as never;
    const job = (flowSource: string | null) =>
      // SAFETY: the fields the loader reads of a job.
      ({
        repo: 'o/r',
        factory: { userId: 'alice', projectId: 'p1', definitionCommit: null },
        run: { flowSource, definitionCommit: null, attempt: 1 },
      }) as never;
    expect((await loadStageEnvironments(github, job('flow')))._unsafeUnwrap()).toBeNull();
    expect((await loadStageEnvironments(github, job(null)))._unsafeUnwrap()).not.toBeNull();
  });

  test('a definition that is not valid starts no agent', async () => {
    const { launched, blocked } = await runFlow('stages:\n  implement:\n    network: nowhere\n');
    expect(launched).toEqual([]);
    expect(blocked[0]).toContain('invalid .funny/factory.yaml');
  });
});

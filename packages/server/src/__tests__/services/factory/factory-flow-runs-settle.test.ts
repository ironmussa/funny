/**
 * How a flow run's end is written (openspec factory-run-settlement, decision
 * 5): from the run as stored when its flow ends; an unreadable run writes
 * nothing.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { errAsync, okAsync } from 'neverthrow';

import { createFactoryFlowRuns } from '../../../services/factory/engine/factory-flow-runs.js';
import { loadFactoryFlow } from '../../../services/factory/flow/factory-flow.js';
import type { FactoryGithubPort } from '../../../services/factory/github/factory-github.js';
import { createFactoryRunsRepository } from '../../../services/factory/runs/factory-runs.js';
import {
  createFactorySettingsService,
  listEnabledFactories,
} from '../../../services/factory/settings/factory-settings.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

const MERGE_ONLY_YAML = `
name: merge-only
nodes:
  - id: merge
    merge:
      method: squash
      delete_branch: true
      require_review: false
      require_regression_proof: false
`;

/** The same flow with its CI wait before the merge. */
const CI_THEN_MERGE_YAML = MERGE_ONLY_YAML.replace(
  'nodes:\n  - id: merge\n',
  'nodes:\n  - id: ci\n    wait_ci: {}\n  - id: merge\n    depends_on: [ci]\n',
);

// SAFETY: the merge-only flow calls only the methods below; the rest of the port is never reached.
const github: FactoryGithubPort = {
  defaultBranch: () => okAsync('main'),
  defaultBranchHead: () => okAsync({ sha: 'base-1', branch: 'main' }),
  readFileAt: () => okAsync(null),
  branchAhead: () => okAsync(true),
  commentOnIssue: () => okAsync(undefined),
  closeIssue: () => okAsync(undefined),
  findPullRequest: () => okAsync(null),
  pullRequests: {
    prState: () => okAsync('open' as const),
    changedFiles: () => okAsync({ files: [], truncated: false }),
    publishReview: () => okAsync({ status: true }),
    baseDistance: () => okAsync({ behindBy: 0, aheadBy: 1 }),
    updateBranch: () => okAsync({ kind: 'updating' as const }),
    commitParents: () => okAsync([]),
    baseChanges: () => okAsync({ commits: [], files: [] }),
    queue: null,
    pullHead: () => okAsync({ sha: 'head-1', baseRef: 'main', autoMerge: false }),
    publishProofCheck: () => okAsync(undefined),
    ciState: () => okAsync({ kind: 'green' as const }),
    // The merge step fails: the flow ends failed with the pull request open.
    merge: () => okAsync({ kind: 'not-mergeable' as const, reason: 'conflicts' }),
  },
} as never;

async function seedRun() {
  const settings = createFactorySettingsService();
  (
    await settings.save('alice', 'p1', {
      enabled: true,
      mode: 'automatic',
      label: 'ready-for-agent',
      flowName: 'merge-only',
      maxConcurrent: 4,
      batch: { size: 1, waitSeconds: 0 },
    })
  )._unsafeUnwrap();
  const [factory] = await listEnabledFactories();
  const runs = createFactoryRunsRepository();
  const started = (
    await runs.start({
      factoryId: factory!.id,
      issueNumber: 1,
      issueTitle: 'An issue',
      state: 'pr_open',
    })
  )._unsafeUnwrap();
  (
    await runs.update(started.id, {
      prUrl: 'https://github.com/o/r/pull/1',
      threadIds: ['impl-1'],
    })
  )._unsafeUnwrap();
  const run = (await runs.get(started.id))._unsafeUnwrap()!;
  const job = {
    factory: factory!,
    repo: 'o/r',
    mode: 'local' as const,
    issue: { number: 1, title: 'An issue', url: 'https://github.com/o/r/issues/1', labels: [] },
    run,
  };
  return { runs, job };
}

interface FactoryNotice {
  title: string;
  body: string;
  url: string;
}

/** Run the job's flow to its end over `runs` and `githubPort`. */
async function runToEnd(
  runs: ReturnType<typeof createFactoryRunsRepository>,
  githubPort: FactoryGithubPort,
  job: Awaited<ReturnType<typeof seedRun>>['job'],
  notified: string[],
  yaml = MERGE_ONLY_YAML,
  notices: FactoryNotice[] = [],
) {
  const flowRuns = createFactoryFlowRuns({
    runs,
    github: githubPort,
    notify: async (_userId, notice) => {
      notified.push(notice.body);
      notices.push(notice);
    },
    launch: async () => {
      throw new Error('no agent expected');
    },
    loadFlow: (_job, context) =>
      loadFactoryFlow(
        'merge-only',
        {
          readDefaultBranchFile: async (path) =>
            path === '.funny/workflows/merge-only.yml' ? okAsync(yaml) : okAsync(null),
        },
        context,
      ),
  });
  await flowRuns.start(job);
  const deadline = Date.now() + 5000;
  while (flowRuns.isActive(job.run.id) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  flowRuns.stopAll();
}

describe('a flow run ends by its stored run', () => {
  beforeEach(async () => {
    const testDb = createTestDb();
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

  test('a failed flow with its pull request open parks the run at the failed step', async () => {
    const { runs, job } = await seedRun();
    const notified: string[] = [];
    await runToEnd(runs, github, job, notified);

    const run = (await runs.get(job.run.id))._unsafeUnwrap();
    expect(run?.state).toBe('waiting_human');
    expect(run?.currentStep).toBe('merge');
    expect(notified).toHaveLength(1);
  });

  // #799 (2026-12-27) waited more than two hours for an approval.
  test('a merge held as high risk tells the enabler once that it waits for their approval', async () => {
    const { runs, job } = await seedRun();
    // SAFETY: as `github` above.
    const risky: FactoryGithubPort = {
      ...github,
      pullRequests: {
        ...github.pullRequests,
        changedFiles: () =>
          okAsync({
            files: [
              {
                path: 'src/db/migrate.ts',
                status: 'modified',
                additions: 1,
                deletions: 0,
                patch: '+x',
              },
            ],
            truncated: false,
          }),
      },
    } as never;
    const notices: FactoryNotice[] = [];
    await runToEnd(runs, risky, job, [], MERGE_ONLY_YAML, notices);

    const run = (await runs.get(job.run.id))._unsafeUnwrap();
    expect(run).toMatchObject({ state: 'waiting_human', failureReason: 'high risk' });
    expect(notices).toHaveLength(1);
    expect(notices[0]!.title).toBe('Issue #1 waits for your approval to merge');
    expect(notices[0]!.body).toStartWith('the change is high risk (touches a sensitive path');
    expect(notices[0]!.url).toBe(`/factory?projects=p1&run=${job.run.id}`);
  });

  test('a step entered again drops the wait an earlier attempt left recorded (#771)', async () => {
    const { runs, job } = await seedRun();
    // A server stopped while the run waited: nothing cleared its record.
    (await runs.update(job.run.id, { mergeWait: { kind: 'queue', position: 1 } }))._unsafeUnwrap();
    // SAFETY: as `github` above.
    const red: FactoryGithubPort = {
      ...github,
      pullRequests: {
        ...github.pullRequests,
        ciState: () => okAsync({ kind: 'failing' as const, checks: [] }),
      },
    } as never;
    await runToEnd(runs, red, job, [], CI_THEN_MERGE_YAML);

    const run = (await runs.get(job.run.id))._unsafeUnwrap();
    expect(run?.currentStep).toBe('ci');
    expect(run?.mergeWait).toBeNull();
  });

  /** `github` counting what the merge step asks of the host. */
  function countingHost() {
    const calls = { heads: 0, merges: 0 };
    // SAFETY: as `github` above.
    const host: FactoryGithubPort = {
      ...github,
      pullRequests: {
        ...github.pullRequests,
        pullHead: () => {
          calls.heads++;
          return okAsync({ sha: 'head-1', baseRef: 'main', autoMerge: false });
        },
        merge: () => {
          calls.merges++;
          return okAsync({
            kind: 'merged' as const,
            method: 'squash' as const,
            branchDeleted: true,
          });
        },
      },
    } as never;
    return { host, calls };
  }

  test('a run reopened with its journal merges from `queued`, instead of being resumed every tick', async () => {
    const { runs, job } = await seedRun();
    await runs.updateInFlight(job.run.id, { state: 'waiting_human' });
    // CI came back, or a Retry: with its journal the flow resumes at the merge.
    const reopened = await runs.reopen(job.run, ['impl-1'], { keepJournal: true });
    expect(reopened._unsafeUnwrap()).toBe('reopened');
    const run = (await runs.get(job.run.id))._unsafeUnwrap()!;
    expect(run.state).toBe('queued');
    const { host, calls } = countingHost();
    await runToEnd(runs, host, { ...job, run }, []);

    expect(calls.merges).toBe(1);
    expect((await runs.get(run.id))._unsafeUnwrap()?.state).toBe('merged');
  });

  test('a run in flight whose state does not lead to the merge is parked, and asks nothing of the host', async () => {
    const { runs, job } = await seedRun();
    await runs.updateInFlight(job.run.id, { state: 'working' });
    const run = (await runs.get(job.run.id))._unsafeUnwrap()!;
    const { host, calls } = countingHost();
    const notified: string[] = [];
    await runToEnd(runs, host, { ...job, run }, notified);

    expect(calls).toEqual({ heads: 0, merges: 0 });
    const ended = (await runs.get(run.id))._unsafeUnwrap();
    expect(ended?.state).toBe('waiting_human');
    expect(ended?.failureReason).toContain('cannot enter its merge step');
    expect(notified).toHaveLength(1);
  });

  test('a run stopped before its merge asks nothing of the host and stays stopped', async () => {
    const { runs, job } = await seedRun();
    await runs.updateInFlight(job.run.id, { state: 'stopped' });
    const { host, calls } = countingHost();
    await runToEnd(runs, host, job, []);

    expect(calls).toEqual({ heads: 0, merges: 0 });
    expect((await runs.get(job.run.id))._unsafeUnwrap()?.state).toBe('stopped');
  });

  test('a run that cannot be read when its flow ends writes nothing', async () => {
    const { runs, job } = await seedRun();
    const notified: string[] = [];
    let flowEnded = false;
    // Reads fail once the merge step answered: the end's read is the one that fails.
    const unreadable = {
      ...runs,
      get: (runId: string) =>
        flowEnded
          ? errAsync({ kind: 'storage' as const, message: 'database unavailable' })
          : runs.get(runId),
    } as typeof runs;
    // SAFETY: as `github` above.
    const failingMerge: FactoryGithubPort = {
      ...github,
      pullRequests: {
        ...github.pullRequests,
        merge: () => {
          flowEnded = true;
          return okAsync({ kind: 'not-mergeable' as const, reason: 'conflicts' });
        },
      },
    } as never;
    await runToEnd(unreadable, failingMerge, job, notified);

    expect(flowEnded).toBe(true);
    const run = (await runs.get(job.run.id))._unsafeUnwrap();
    // Left as the merge step wrote it: no park, no failure, no notification.
    expect(run?.state).toBe('merging');
    expect(notified).toEqual([]);
  });
});

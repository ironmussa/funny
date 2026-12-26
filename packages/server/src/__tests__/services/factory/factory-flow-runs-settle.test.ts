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

/** Run the job's flow to its end over `runs` and `githubPort`. */
async function runToEnd(
  runs: ReturnType<typeof createFactoryRunsRepository>,
  githubPort: FactoryGithubPort,
  job: Awaited<ReturnType<typeof seedRun>>['job'],
  notified: string[],
  yaml = MERGE_ONLY_YAML,
) {
  const flowRuns = createFactoryFlowRuns({
    runs,
    github: githubPort,
    notify: async (_userId, notice) => {
      notified.push(notice.body);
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

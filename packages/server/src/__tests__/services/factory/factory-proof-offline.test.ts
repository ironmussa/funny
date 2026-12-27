/**
 * A regression proof whose runner is offline (#821): its start, and the new
 * start of a proof the runner lost, wait for the runner as the poll does. A
 * runner that stays away parks the run with a reason of its own and frees the
 * repository's merge lane.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { decodeFactoryRunReason } from '@funny/shared/contracts/factory';
import { err, ok, okAsync } from 'neverthrow';

import { createFactoryFlowRuns } from '../../../services/factory/engine/factory-flow-runs.js';
import { testProvider } from '../../../services/factory/engine/factory-step-capabilities/testing.js';
import { loadFactoryFlow } from '../../../services/factory/flow/factory-flow.js';
import type { FactoryGithubPort } from '../../../services/factory/github/factory-github.js';
import { proveOnRunner, type FactoryProofDeps } from '../../../services/factory/proof/index.js';
import {
  createFactoryRunsRepository,
  type UpdateRunInput,
} from '../../../services/factory/runs/index.js';
import {
  createFactorySettingsService,
  listEnabledFactories,
} from '../../../services/factory/settings/factory-settings.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

const OFFLINE = 'runner unavailable: general-runner-offline';
const rules = [{ globs: ['**/*.test.ts'], command: 'bun test {{files}}' }];
const passed = ok({ state: 'done', result: { verdict: 'pass', headSha: 'sha-head' } });

type Started = Awaited<ReturnType<FactoryProofDeps['startProof']>>;
type Polled = Awaited<ReturnType<FactoryProofDeps['pollProof']>>;

/** A runner that gives these answers in turn, the last one again and again. */
function runner(script: { starts?: Started[]; polls?: Polled[]; graceMs?: number }) {
  const starts = script.starts ?? [ok({ proofId: 'p1', state: 'running' })];
  const polls = script.polls ?? [passed];
  const seen = { starts: 0, polled: new Array<string>(), cancelled: new Array<string>() };
  const proof: FactoryProofDeps = {
    pollMs: 1,
    offlineGraceMs: script.graceMs ?? 2_000,
    startProof: async () => starts[Math.min(seen.starts++, starts.length - 1)]!,
    pollProof: async (_threadId, proofId) => {
      seen.polled.push(proofId);
      return polls[Math.min(seen.polled.length, polls.length) - 1]!;
    },
    cancelProof: async (_threadId, proofId) => {
      seen.cancelled.push(proofId);
    },
  };
  return { proof, seen };
}

const started = (proofId: string): Started => ok({ proofId, state: 'running' });
const live = () => new AbortController().signal;

const pullRequests = {
  prState: () => okAsync('open' as const),
  changedFiles: () => okAsync({ files: [], truncated: false }),
  publishReview: () => okAsync({ status: true }),
  baseDistance: () => okAsync({ behindBy: 0, aheadBy: 1 }),
  updateBranch: () => okAsync({ kind: 'updating' as const }),
  commitParents: () => okAsync([]),
  baseChanges: () => okAsync({ commits: [], files: [] }),
  queue: null,
  pullHead: () => okAsync({ sha: 'sha-head', baseRef: 'main', autoMerge: false }),
  publishProofCheck: () => okAsync(undefined),
  ciState: () => okAsync({ kind: 'green' as const }),
  merge: () =>
    okAsync({ kind: 'merged' as const, method: 'squash' as const, branchDeleted: false }),
};

/** The `merge` step of a run with an open pull request, proving on `proof`. */
async function merge(proof: FactoryProofDeps, signal = live()) {
  const written: UpdateRunInput[] = [];
  const provider = testProvider({
    scope: {
      runId: 'r1',
      userId: 'alice',
      projectId: 'p1',
      repo: 'o/r',
      mode: 'local',
      issueNumber: 7,
      issueTitle: 'Fix it',
      branch: 'factory/issue-7-r1',
    },
    threadIds: ['t1'],
    prUrl: 'https://github.com/o/r/pull/9',
    launchStartedAt: null,
    findLaunched: async () => null,
    launch: async () => {
      throw new Error('no agent expected');
    },
    waitThread: async () => ({ status: 'completed' as const }),
    github: {
      branchAhead: () => okAsync(true),
      commentOnIssue: () => okAsync(undefined),
      findPullRequest: () => okAsync(null),
      pullRequests,
    },
    record: async (input) => {
      written.push(input);
    },
    signal,
    proof,
  });
  const result = await provider.merge({ requireReview: false, regressionProof: { rules } });
  const parked = written.find((input) => input.state === 'waiting_human');
  return { result, parked };
}

describe('merge while the runner is offline', () => {
  test('back shortly after the proof was asked for: the proof runs and it merges', async () => {
    const { proof, seen } = runner({ starts: [err(OFFLINE), err(OFFLINE), started('p1')] });
    const { result, parked } = await merge(proof);
    expect(result).toMatchObject({ ok: true, output: 'merged' });
    expect(parked).toBeUndefined();
    expect(seen.starts).toBe(3);
  });

  test('back shortly after a lost proof was asked for again: the proof runs and it merges', async () => {
    const { proof, seen } = runner({
      starts: [started('p1'), err(OFFLINE), err(OFFLINE), started('p2')],
      polls: [err('proof-not-found'), passed],
    });
    const { result, parked } = await merge(proof);
    expect(result).toMatchObject({ ok: true, output: 'merged' });
    expect(parked).toBeUndefined();
    expect(seen.polled).toEqual(['p1', 'p2']);
  });

  test.each([
    ['at the start', { starts: [err(OFFLINE)] }],
    [
      'at the new start of a lost proof',
      { starts: [started('p1'), err(OFFLINE)], polls: [err('proof-not-found')] },
    ],
    ['while the proof runs', { polls: [err(OFFLINE)] }],
  ])('away past the grace %s: the run waits for a person and says why', async (_when, script) => {
    const { result, parked } = await merge(runner({ ...script, graceMs: 5 }).proof);
    expect(result.ok).toBe(false);
    expect(decodeFactoryRunReason(parked?.failureReason ?? null)).toEqual({
      kind: 'proof-runner-offline',
    });
  });

  test('a proof the runner refuses to start keeps its own error, and is not asked for again', async () => {
    const { proof, seen } = runner({ starts: [err('runner answered 500: git failed')] });
    const { result, parked } = await merge(proof);
    expect(result.error).toBe(
      'Regression proof unavailable: could not start: runner answered 500: git failed',
    );
    expect(parked).toBeUndefined();
    expect(seen.starts).toBe(1);
  });

  test('a run stopped during the wait is not parked', async () => {
    const controller = new AbortController();
    const { proof } = runner({ starts: [err(OFFLINE)] });
    const merging = merge({ ...proof, pollMs: 60_000 }, controller.signal);
    await Bun.sleep(5);
    controller.abort();
    const { result, parked } = await merging;
    expect(result.error).toContain('the run was stopped');
    expect(parked).toBeUndefined();
  });
});

describe('proving on a runner that is offline', () => {
  test.each([
    ['the start', { starts: [err(OFFLINE), started('late')] }, 1],
    [
      'the new start of a lost proof',
      {
        starts: [started('p1'), err(OFFLINE), started('late')],
        polls: [err('proof-not-found')],
      },
      2,
    ],
  ])('an abort while %s waits ends it at once and starts nothing', async (_what, script, asked) => {
    const controller = new AbortController();
    const { proof, seen } = runner(script);
    // Between two tries the wait is a minute: only the abort can end it in time.
    const startProof: FactoryProofDeps['startProof'] = async (...args) => {
      const answer = await proof.startProof(...args);
      if (answer.isErr()) setTimeout(() => controller.abort(), 5);
      return answer;
    };
    const slow = { ...proof, pollMs: 60_000, offlineGraceMs: 120_000, startProof };
    const proved = await proveOnRunner(slow, 't1', { rules }, controller.signal);
    expect(proved).toMatchObject({ kind: 'unavailable', why: 'the run was stopped.' });
    expect(seen.starts).toBe(asked);
  });

  test('a run already stopped starts no proof', async () => {
    const { proof, seen } = runner({});
    const proved = await proveOnRunner(proof, 't1', { rules }, AbortSignal.abort());
    expect(proved).toMatchObject({ kind: 'unavailable', why: 'the run was stopped.' });
    expect(seen.starts).toBe(0);
  });

  test.each([
    ['the start', { starts: [err('boom')] }, 'could not start: boom', 1],
    [
      'the new start of a lost proof',
      { starts: [started('p1'), err('boom')], polls: [err('proof-not-found')] },
      'could not restart: boom',
      2,
    ],
  ])('another error at %s ends the proof at once', async (_what, script, why, asked) => {
    const { proof, seen } = runner(script);
    expect(await proveOnRunner(proof, 't1', { rules }, live())).toMatchObject({
      kind: 'unavailable',
      why,
    });
    expect(seen.starts).toBe(asked);
  });

  test('a proof lost twice is started again only once', async () => {
    const { proof, seen } = runner({
      starts: [started('p1'), err(OFFLINE), started('p2')],
      polls: [err('proof-not-found')],
    });
    expect(await proveOnRunner(proof, 't1', { rules }, live())).toMatchObject({
      kind: 'unavailable',
      why: 'poll failed: proof-not-found',
    });
    expect(seen.starts).toBe(3);
  });

  test('the wait for the runner does not come out of the time the proof has', async () => {
    const { proof } = runner({});
    const back = Date.now() + 400;
    const late: FactoryProofDeps = {
      ...proof,
      startProof: async () => (Date.now() < back ? err(OFFLINE) : started('p1')),
    };
    // With the minute of slack the proof has 200 ms: less than the runner is away.
    const proved = await proveOnRunner(late, 't1', { rules, timeoutMs: -59_800 }, live());
    expect(proved.kind).toBe('result');
  });
});

// `merge` proves the head itself, with the rules of the flow's proof step, which comes after it.
const FLOW_YAML = `
name: merging
nodes:
  - id: ci
    wait_ci: {}
  - id: merge
    depends_on: [ci]
    merge:
      method: squash
      require_review: false
  - id: proof
    depends_on: [merge]
    regression_proof:
      rules:
        - globs: ['**/*.test.ts']
          command: 'bun test {{files}}'
`;

describe('the merge lane of a run whose runner stays away', () => {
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

  test('another run merges, and a retry proves the first one again', async () => {
    const settings = createFactorySettingsService();
    (
      await settings.save('alice', 'p1', {
        enabled: true,
        mode: 'automatic',
        flowName: 'merging',
        maxConcurrent: 4,
        batch: { size: 1, waitSeconds: 0 },
      })
    )._unsafeUnwrap();
    const [factory] = await listEnabledFactories();
    const runs = createFactoryRunsRepository();
    const stored = async (id: string) => (await runs.get(id))._unsafeUnwrap()!;
    const seed = async (issueNumber: number) => {
      const run = (
        await runs.start({
          factoryId: factory!.id,
          issueNumber,
          issueTitle: 'It',
          state: 'pr_open',
        })
      )._unsafeUnwrap();
      await runs.update(run.id, {
        prUrl: `https://github.com/o/r/pull/${issueNumber}`,
        threadIds: [`impl-${issueNumber}`],
      });
      return run.id;
    };
    const away = await seed(1);
    const other = await seed(2);

    const starts: string[] = [];
    let offline = true;
    const issue = (number: number) => ({ number, title: 'It', url: 'https://x', labels: [] });
    // SAFETY: the flow merges and proves only, which call the methods below.
    const github: FactoryGithubPort = {
      defaultBranch: () => okAsync('main'),
      defaultBranchHead: () => okAsync({ sha: 'base-1', branch: 'main' }),
      readFileAt: () => okAsync(null),
      getIssue: (_reader: unknown, number: number) => okAsync(issue(number)),
      closeIssue: () => okAsync(undefined),
      commentOnIssue: () => okAsync(undefined),
      pullRequests,
    } as never;
    const flows = createFactoryFlowRuns({
      runs,
      github,
      notify: async () => undefined,
      launch: async () => {
        throw new Error('no agent expected');
      },
      proofPollMs: 1,
      proofOfflineGraceMs: 50,
      proof: () => ({
        startProof: async (threadId) => {
          starts.push(threadId);
          return offline && threadId === 'impl-1' ? err(OFFLINE) : started('p1');
        },
        pollProof: async () => passed,
      }),
      loadFlow: (_job, context) =>
        loadFactoryFlow(
          'merging',
          {
            readDefaultBranchFile: async (path) =>
              okAsync(path === '.funny/workflows/merging.yml' ? FLOW_YAML : null),
          },
          context,
        ),
    });
    const start = async (id: string) => {
      const run = await stored(id);
      const job = { factory: factory!, repo: 'o/r', mode: 'local' as const, run };
      await flows.start({ ...job, issue: issue(run.issueNumber!) });
    };
    const ended = async (...ids: string[]) => {
      const deadline = Date.now() + 5_000;
      while (ids.some((id) => flows.isActive(id)) && Date.now() < deadline) await Bun.sleep(5);
    };

    await start(away);
    while (starts.length === 0) await Bun.sleep(1);
    // Behind it in the same lane, while it waits for the runner.
    await start(other);
    await ended(away, other);
    const parked = await stored(away);
    expect(parked).toMatchObject({ state: 'waiting_human', currentStep: 'merge' });
    expect(decodeFactoryRunReason(parked.failureReason)).toEqual({ kind: 'proof-runner-offline' });
    expect(parked.regressionProof).toBeNull();
    expect((await stored(other)).state).toBe('merged');

    offline = false;
    (await runs.reopen(parked, parked.threadIds, { retry: true }))._unsafeUnwrap();
    starts.length = 0;
    await start(away);
    await ended(away);
    flows.stopAll();
    flows.stopAll();
    expect(starts).toEqual(['impl-1']);
    expect((await stored(away)).state).toBe('merged');
  });
});

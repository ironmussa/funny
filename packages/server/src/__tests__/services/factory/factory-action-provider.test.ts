/**
 * The factory's server provider on its own: replaying steps that continued the
 * same thread, and a thread whose launch raced a stop.
 */
import { beforeEach, describe, expect, spyOn, test } from 'bun:test';

import type { PullRequestFile } from '@funny/core/github-app';
import { EMPTY_FACTORY_RUN_METRICS, type FactoryChangeKind } from '@funny/shared/contracts/factory';
import type { RegressionProofOpts } from '@funny/workflows/compiler';
import { err, errAsync, ok, okAsync, type Result, type ResultAsync } from 'neverthrow';

import * as telemetry from '../../../lib/telemetry.js';
import {
  countCiResult,
  MAX_STALE_MERGES,
  MERGE_HOLD_REASONS,
  NO_CHANGE_LINE,
  regressionTestRequired,
} from '../../../services/factory/engine/factory-action-provider.js';
import {
  testProvider,
  type StepTestHost,
} from '../../../services/factory/engine/factory-step-capabilities/testing.js';
import type { KeptWorktree } from '../../../services/factory/engine/factory-thread-requests.js';
import type {
  FactoryMergeOptions,
  FactoryMergeOutcome,
  FactoryProofCheck,
} from '../../../services/factory/github/factory-pull-requests.js';
import type { HostCallError } from '../../../services/factory/host/index.js';
import { cleanMergeHost } from '../../helpers/factory-landing-fake.js';

const scope = {
  runId: 'r1',
  userId: 'alice',
  projectId: 'p1',
  repo: 'o/r',
  mode: 'local' as const,
  issueNumber: 7,
  issueTitle: 'Fix it',
  branch: 'factory/issue-7-r1',
};

/** A passing verdict of the flow's review step for `sha` (the merge gate needs one). */
const reviewed = (sha: string) => ({
  sha,
  verdict: 'pass' as const,
  findings: [],
  reviewedAt: '2026-11-22T00:00:00.000Z',
});

/** The GitHub side the provider tests start from. */
const defaultGithub = () => ({
  branchAhead: () => okAsync(true),
  commentOnIssue: () => okAsync(undefined),
  findPullRequest: () => okAsync(null),
  pullRequests: {
    prState: () => okAsync('open' as const),
    changedFiles: () => okAsync({ files: [], truncated: false }),
    publishReview: () => okAsync({ status: true }),
    baseDistance: () => okAsync({ behindBy: 0, aheadBy: 1 }),
    updateBranch: () => okAsync({ kind: 'updating' as const }),
    commitParents: () => okAsync([]),
    baseChanges: () => okAsync({ commits: [], files: [] }),
    queue: {
      required: () => okAsync(false),
      enqueue: () => okAsync({ kind: 'queued' as const }),
      state: () => okAsync({ kind: 'merged' as const, position: null }),
    },
    pullHead: () => okAsync({ sha: 'sha-head', baseRef: 'main', autoMerge: false }),
    publishProofCheck: () => okAsync(undefined),
    ciState: () => okAsync({ kind: 'green' as const }),
    merge: () =>
      okAsync({ kind: 'merged' as const, method: 'squash' as const, branchDeleted: false }),
  },
});

function providerWith(over: Partial<StepTestHost> = {}) {
  const waited: string[] = [];
  const deps = {
    scope,
    // The fakes' head commit passed review, so these tests reach what they test.
    reviews: [reviewed('sha-head')],
    threadIds: new Array<string>(),
    prUrl: null,
    launchStartedAt: null,
    findLaunched: async () => null,
    launch: async () => ok({ thread: { id: 't-new' }, threadId: 't-new', runnerId: 'r' }),
    waitThread: async (threadId: string) => {
      waited.push(threadId);
      return { status: 'completed' as const, output: 'done' };
    },
    github: defaultGithub(),
    record: async () => undefined,
    signal: new AbortController().signal,
    ...over,
  };
  return { provider: testProvider(deps), waited };
}

describe('factory action provider', () => {
  describe('a pull request opened against another branch than the base', () => {
    /** What the step wrote to the run, in order. */
    let written: Record<string, unknown>[] = [];
    beforeEach(() => {
      written = [];
    });

    function withPr(baseRef: string, retarget?: (base: string) => Promise<Result<void, string>>) {
      const github = {
        ...defaultGithub(),
        findPullRequest: () =>
          okAsync({ number: 9, url: 'https://github.com/o/r/pull/9', baseRef }),
      };
      return providerWith({
        github,
        defaultBranch: () => okAsync('develop'),
        record: async (update) => {
          written.push({ ...update });
        },
        ...(retarget && { retarget }),
      }).provider;
    }

    /** The pull request base the run stores last (issue #618), as the board reads it. */
    const storedPrBase = () =>
      written.filter((update) => 'prBase' in update).at(-1)?.prBase ?? undefined;

    test('is pointed at the base the factory merges into', async () => {
      const targets: string[] = [];
      const provider = withPr('main', async (base) => {
        targets.push(base);
        return ok(undefined);
      });
      expect(await provider.createPr({ cwd: '', title: 'Fix it' })).toMatchObject({ ok: true });
      expect(targets).toEqual(['develop']);
      // Issue #618: the run keeps the base the pull request merges into now.
      expect(storedPrBase()).toBe('develop');
    });

    test('already on the base, it is left alone', async () => {
      const targets: string[] = [];
      const provider = withPr('develop', async (base) => {
        targets.push(base);
        return ok(undefined);
      });
      expect(await provider.createPr({ cwd: '', title: 'Fix it' })).toMatchObject({ ok: true });
      expect(targets).toEqual([]);
      expect(storedPrBase()).toBe('develop');
    });

    test('that cannot be retargeted stops the run before anything merges elsewhere', async () => {
      const provider = withPr('main', async () => err('GitHub answered 422'));
      const result = await provider.createPr({ cwd: '', title: 'Fix it' });
      expect(result.ok).toBe(false);
      expect(result.error).toContain('merges into main');
      // The board sees where it really merges, not where it should.
      expect(storedPrBase()).toBe('main');
    });

    // #772 (2026-12-26): stacked on #787, which merged and whose branch GitHub deleted.
    describe('of a run stacked on another one', () => {
      const stackedOn = {
        runId: 'blocker',
        issueNumber: 787,
        branch: 'factory/issue-787-blocker',
        retargeted: false,
      };
      function stackedPr(baseRef: string, blocker: 'merged' | 'in-flight', missing?: string) {
        const targets: string[] = [];
        const { provider } = providerWith({
          github: {
            ...defaultGithub(),
            findPullRequest: () =>
              okAsync({ number: 9, url: 'https://github.com/o/r/pull/9', baseRef }),
          },
          defaultBranch: () => okAsync('main'),
          stackedOn,
          blockerState: async () => blocker,
          missingBase: async () => missing ?? null,
          record: async (update) => {
            written.push({ ...update });
          },
          retarget: async (base) => {
            targets.push(base);
            return base === stackedOn.branch && blocker === 'merged'
              ? err('GitHub answered 422')
              : ok(undefined);
          },
        });
        return { provider, targets };
      }
      const storedStack = () => written.filter((update) => 'stackedOn' in update).at(-1)?.stackedOn;

      test("that merged stays on the run's base, never the deleted branch", async () => {
        const { provider, targets } = stackedPr('main', 'merged');
        expect(await provider.createPr({ cwd: '', title: 'Fix it' })).toMatchObject({ ok: true });
        expect(targets).toEqual([]);
        expect(storedPrBase()).toBe('main');
        expect(storedStack()).toEqual({ ...stackedOn, retargeted: true });
      });

      test("that merged is moved from its branch to the run's base", async () => {
        const { provider, targets } = stackedPr(stackedOn.branch, 'merged');
        expect(await provider.createPr({ cwd: '', title: 'Fix it' })).toMatchObject({ ok: true });
        expect(targets).toEqual(['main']);
        expect(storedStack()).toEqual({ ...stackedOn, retargeted: true });
      });

      test("that merged still parks when the run's own base is gone", async () => {
        const { provider, targets } = stackedPr(stackedOn.branch, 'merged', 'main');
        expect(await provider.createPr({ cwd: '', title: 'Fix it' })).toMatchObject({
          ok: false,
          metadata: { outcome: 'base_missing' },
        });
        expect(targets).toEqual([]);
      });

      test('that is in flight is pointed at its branch', async () => {
        const { provider, targets } = stackedPr('main', 'in-flight', 'main');
        expect(await provider.createPr({ cwd: '', title: 'Fix it' })).toMatchObject({ ok: true });
        expect(targets).toEqual([stackedOn.branch]);
        expect(storedStack()).toBeUndefined();
      });
    });
  });

  test('a replayed step that a later step continued on the same thread does not wait on it', async () => {
    const { provider, waited } = providerWith({ threadIds: ['A', 'A'] });
    // The implement step: the fix (step 2) already ran on A after it.
    expect(await provider.spawnAgent({ prompt: 'implement', cwd: '' })).toMatchObject({ ok: true });
    expect(waited).toEqual([]);
    // The last recorded step is the one still waited on.
    expect(await provider.spawnAgent({ prompt: 'fix', cwd: '' })).toMatchObject({ ok: true });
    expect(waited).toEqual(['A']);
  });

  test("a new thread is launched on the run's branch, so its worktree and the PR share one", async () => {
    const bodies: Record<string, unknown>[] = [];
    const { provider } = providerWith({
      launch: async (body) => {
        bodies.push(body);
        return ok({ thread: { id: 't-new' }, threadId: 't-new', runnerId: 'r' });
      },
    });
    await provider.spawnAgent({ prompt: 'implement', cwd: '' });
    expect(bodies).toHaveLength(1);
    // Required (#457, #483, #488): a thread put on another branch is refused on every later step.
    expect(bodies[0]).toMatchObject({
      branch: 'factory/issue-7-r1',
      requireBranch: true,
      source: 'factory',
    });
  });

  // Runs #227-#230 started from the branch the enabler's checkout was on:
  // #227's pull request carried 11 commits that were not the agent's.
  test("a worktree run starts from the remote's default branch, not the checkout's", async () => {
    const bodies: Record<string, unknown>[] = [];
    const { provider } = providerWith({
      scope: { ...scope, mode: 'worktree' as const },
      defaultBranch: async () => ok('master'),
      launch: async (body) => {
        bodies.push(body);
        return ok({ thread: { id: 't-new' }, threadId: 't-new', runnerId: 'r' });
      },
    });
    await provider.spawnAgent({ prompt: 'implement', cwd: '' });
    expect(bodies[0]).toMatchObject({
      mode: 'worktree',
      branch: 'factory/issue-7-r1',
      baseBranch: 'master',
      baseFromRemote: true,
    });
  });

  test('a run whose send chose another branch to start from starts there, not from its base', async () => {
    const bodies: Record<string, unknown>[] = [];
    const { provider } = providerWith({
      scope: { ...scope, mode: 'worktree' as const },
      defaultBranch: async () => ok('qa'),
      startBranch: 'main',
      launch: async (body) => {
        bodies.push(body);
        return ok({ thread: { id: 't-new' }, threadId: 't-new', runnerId: 'r' });
      },
    });
    await provider.spawnAgent({ prompt: 'implement', cwd: '' });
    expect(bodies[0]).toMatchObject({ baseBranch: 'main', baseFromRemote: true });
  });

  test('a worktree run does not start when the default branch cannot be read', async () => {
    let launches = 0;
    const { provider } = providerWith({
      scope: { ...scope, mode: 'worktree' as const },
      defaultBranch: async () => err({ message: 'GitHub answered 500' }),
      launch: async () => {
        launches++;
        return ok({ thread: { id: 't-new' }, threadId: 't-new', runnerId: 'r' });
      },
    });
    const result = await provider.spawnAgent({ prompt: 'implement', cwd: '' });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('default branch');
    expect(launches).toBe(0);
  });

  test('a local run names no base branch', async () => {
    const bodies: Record<string, unknown>[] = [];
    const { provider } = providerWith({
      defaultBranch: async () => ok('master'),
      launch: async (body) => {
        bodies.push(body);
        return ok({ thread: { id: 't-new' }, threadId: 't-new', runnerId: 'r' });
      },
    });
    await provider.spawnAgent({ prompt: 'implement', cwd: '' });
    expect(bodies[0]).not.toHaveProperty('baseBranch');
  });

  test('a thread whose launch finished after the run was stopped is stopped', async () => {
    const controller = new AbortController();
    const abandoned: string[] = [];
    const { provider } = providerWith({
      signal: controller.signal,
      launch: async () => {
        controller.abort(); // the member clicked Stop while the runner was creating it
        return ok({ thread: { id: 't-late' }, threadId: 't-late', runnerId: 'r' });
      },
      waitThread: async () => ({ status: 'cancelled' as const }),
      abandon: async (threadId) => {
        abandoned.push(threadId);
      },
    });
    await provider.spawnAgent({ prompt: 'implement', cwd: '' });
    expect(abandoned).toEqual(['t-late']);
  });

  test('an interrupted launch is adopted by the stable title prefix, not the full title', async () => {
    const prefixes: string[] = [];
    let launches = 0;
    const { provider } = providerWith({
      launchStartedAt: new Date().toISOString(),
      findLaunched: async (prefix) => {
        prefixes.push(prefix);
        return 't-orphan';
      },
      launch: async () => {
        launches++;
        return ok({ thread: {}, threadId: 't-new', runnerId: 'r' });
      },
    });
    await provider.spawnAgent({ prompt: 'implement', cwd: '' });
    expect(prefixes).toEqual(['[Factory] #7 ']);
    expect(launches).toBe(0);
  });
});

describe('factory action provider integration metrics', () => {
  const PR = 'https://github.com/o/r/pull/5';
  const failing = {
    kind: 'failing' as const,
    checks: [{ name: 'test', excerpt: 'boom' }],
  } as never;

  test('counts each CI verdict as a round and a red one as red, and stores the counters', async () => {
    const recorded: unknown[] = [];
    const gates: unknown[] = [];
    const looks = [failing, { kind: 'green' as const }];
    const { provider } = providerWith({
      prUrl: PR,
      github: {
        branchAhead: () => okAsync(true),
        commentOnIssue: () => okAsync(undefined),
        findPullRequest: () => okAsync(null),
        pullRequests: {
          prState: () => okAsync('open' as const),
          changedFiles: () => okAsync({ files: [], truncated: false }),
          publishReview: () => okAsync({ status: true }),
          baseDistance: () => okAsync({ behindBy: 0, aheadBy: 1 }),
          updateBranch: () => okAsync({ kind: 'updating' as const }),
          commitParents: () => okAsync([]),
          baseChanges: () => okAsync({ commits: [], files: [] }),
          queue: {
            required: () => okAsync(false),
            enqueue: () => okAsync({ kind: 'queued' as const }),
            state: () => okAsync({ kind: 'merged' as const, position: null }),
          },
          pullHead: () => okAsync({ sha: 'sha-head', baseRef: 'main', autoMerge: false }),
          publishProofCheck: () => okAsync(undefined),
          ciState: () => okAsync(looks.shift()!),
          merge: () =>
            okAsync({ kind: 'merged' as const, method: 'squash' as const, branchDeleted: false }),
        },
      },
      record: async (input) => {
        if (input.metrics) recorded.push(input.metrics);
      },
      gateDecided: async (decision) => {
        gates.push(decision);
      },
    });
    expect(await provider.waitCi({})).toMatchObject({ ok: false });
    expect(await provider.waitCi({})).toMatchObject({ ok: true });
    expect(recorded.at(-1)).toMatchObject({ ciRounds: 2, ciRed: 1, conflicts: 0 });
    // Each round is a gate decision on the commit it judged (openspec factory-gate-outcomes).
    expect(gates.filter((g) => (g as { gate: string }).gate === 'ci')).toEqual([
      { gate: 'ci', headSha: 'sha-head', outcome: 'fail', reason: 'red' },
      { gate: 'ci', headSha: 'sha-head', outcome: 'pass', reason: 'green' },
    ]);
  });

  test('a resumed run keeps counting from its stored counters', async () => {
    const recorded: unknown[] = [];
    const { provider } = providerWith({
      prUrl: PR,
      metrics: {
        ciRounds: 2,
        ciRed: 1,
        conflicts: 0,
        ciBlocked: 0,
        ciTimeouts: 0,
        agentFixes: 1,
        reviews: 0,
        reviewFails: 0,
        mergeHolds: 0,
        mergeSentBack: 0,
        integrateRounds: 0,
        conflictsResolvedWithoutLlm: 0,
        conflictsSentToAgent: 0,
        weaveIntegrations: 0,
        mergeRoundsToAgent: 0,
        queueWaitMs: 0,
        batchSize: 0,
        bisectionRounds: 0,
        ciFlakes: 0,
      },
      record: async (input) => {
        if (input.metrics) recorded.push(input.metrics);
      },
    });
    await provider.waitCi({});
    expect(recorded.at(-1)).toMatchObject({ ciRounds: 3, ciRed: 1, agentFixes: 1 });
  });

  test('a follow-up once the pull request is open counts as an agent fix', async () => {
    const recorded: unknown[] = [];
    const { provider } = providerWith({
      threadIds: ['A'],
      prUrl: PR,
      continuation: {
        followUp: async () => ok(undefined),
        completedAt: async () => null,
        followedUpSince: async () => false,
      },
      record: async (input) => {
        if (input.metrics) recorded.push(input.metrics);
      },
    });
    await provider.spawnAgent({ prompt: 'implement', cwd: '' });
    await provider.spawnAgent({ prompt: 'fix the checks', cwd: '' });
    expect(recorded.at(-1)).toMatchObject({ agentFixes: 1, ciRounds: 0 });
  });

  // #619: once the agent's fix ended, the run stayed `fixing` through its proof and
  // integration, so the board showed it in Implementing as "Fixing CI".
  test('a fix step that ends puts the run back on its pull request', async () => {
    const states: unknown[] = [];
    const { provider } = providerWith({
      threadIds: ['A'],
      prUrl: PR,
      continuation: {
        followUp: async () => ok(undefined),
        completedAt: async () => null,
        followedUpSince: async () => false,
      },
      record: async (input) => {
        if (input.state) states.push(input.state);
      },
    });
    await provider.spawnAgent({ prompt: 'implement', cwd: '' });
    await provider.spawnAgent({ prompt: 'settle the conflict', cwd: '' });
    expect(states.at(-1)).toBe('pr_open');
    expect(states).toContain('fixing');
  });

  // #455, #481: the follow-up asking to settle merge conflicts reached a
  // day-old session that could not resume; the thread failed in a second and
  // both runs parked for a person, though the error asks to send it again.
  describe('a follow-up whose agent lost its session', () => {
    function lostSession(error: string) {
      const sent: string[] = [];
      let waits = 0;
      const { provider } = providerWith({
        threadIds: ['A'],
        continuation: {
          followUp: async (_threadId: string, prompt: string) => {
            sent.push(prompt);
            return ok(undefined);
          },
          completedAt: async () => null,
          followedUpSince: async () => false,
        },
        // The implement step (replayed), then the follow-up: it fails once.
        waitThread: async () => {
          waits += 1;
          return waits === 2
            ? { status: 'failed' as const }
            : { status: 'completed' as const, output: 'done' };
        },
        lastAgentError: async () => error,
      });
      return { provider, sent };
    }

    test('is sent once more, and the step takes that turn', async () => {
      const { provider, sent } = lostSession(
        'Session resume failed (0 turns). Re-send your message to continue with full conversation context.',
      );
      await provider.spawnAgent({ prompt: 'implement', cwd: '' });
      const result = await provider.spawnAgent({ prompt: 'settle the conflicts', cwd: '' });
      expect(sent).toEqual(['settle the conflicts', 'settle the conflicts']);
      expect(result).toMatchObject({ ok: true, output: 'done' });
    });

    test('another failure is not sent again', async () => {
      const { provider, sent } = lostSession('The model is overloaded.');
      await provider.spawnAgent({ prompt: 'implement', cwd: '' });
      const result = await provider.spawnAgent({ prompt: 'settle the conflicts', cwd: '' });
      expect(sent).toEqual(['settle the conflicts']);
      expect(result.ok).toBe(false);
    });
  });

  // openspec factory-definition-and-measurement, 3.8: a refused connection shown on the run.
  describe('an agent step under a network policy', () => {
    function stepWith(over: Partial<StepTestHost>) {
      const noted: { stepId: string; threadId: string; hosts: readonly string[] }[] = [];
      const asked: string[] = [];
      const { provider } = providerWith({
        flowStages: { implement: { network: { allow: ['github.com'] } } },
        refusedHosts: async (threadId) => {
          asked.push(threadId);
          return ['registry.npmjs.org:443'];
        },
        recordRefusedHosts: async (stepId, threadId, hosts) => {
          noted.push({ stepId, threadId, hosts });
        },
        ...over,
      });
      return { provider, noted, asked };
    }

    test('records the hosts the sandbox refused on the step', async () => {
      const { provider, noted } = stepWith({});
      const result = await provider.spawnAgent({
        prompt: 'implement',
        cwd: '',
        stepId: 'implement',
      });
      expect(result.ok).toBe(true);
      expect(noted).toEqual([
        { stepId: 'implement', threadId: 't-new', hosts: ['registry.npmjs.org:443'] },
      ]);
    });

    test('a failed step names the hosts the sandbox refused', async () => {
      const { provider } = stepWith({ waitThread: async () => ({ status: 'failed' as const }) });
      const result = await provider.spawnAgent({
        prompt: 'implement',
        cwd: '',
        stepId: 'implement',
      });
      expect(result.ok).toBe(false);
      expect(result.error).toContain(
        "The sandbox refused connections to registry.npmjs.org:443 (not in the stage's network.allow).",
      );
    });

    test('a step whose stage declares no network policy reads no refusals', async () => {
      const { provider, asked, noted } = stepWith({ flowStages: {} });
      await provider.spawnAgent({ prompt: 'implement', cwd: '', stepId: 'implement' });
      expect(asked).toEqual([]);
      expect(noted).toEqual([]);
    });
  });

  test('a stop or an access error is not a CI round', () => {
    const base = { ...EMPTY_FACTORY_RUN_METRICS };
    expect(countCiResult(base, { ok: false, error: 'The run was stopped.' })).toBeNull();
    expect(
      countCiResult(base, { ok: false, error: 'no access', metadata: { kind: 'auth' } }),
    ).toBeNull();
    expect(
      countCiResult(base, { ok: false, error: 'x', metadata: { verdict: 'conflict' } }),
    ).toMatchObject({ ciRounds: 1, conflicts: 1 });
  });
});

describe('factory action provider regression proof', () => {
  const rules = [{ globs: ['**/*.test.ts'], command: 'bun test {{files}}' }];
  const done = (verdict: string) =>
    ok({ state: 'done', result: { verdict, headSha: 'sha-head', files: [] } });

  test('the runner resolves the commit: the server sends no headSha or defaultBranch', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const recorded: unknown[] = [];
    const { provider } = providerWith({
      threadIds: ['t1'],
      proof: {
        startProof: async (_threadId, body) => {
          bodies.push(body);
          return ok({ proofId: 'p1', state: 'running' });
        },
        pollProof: async () => done('pass'),
      },
      record: async (input) => {
        if (input.regressionProof) recorded.push(input.regressionProof);
      },
    });
    const result = await provider.regressionProof!({ rules });
    expect(result.ok).toBe(true);
    expect(bodies[0]).not.toHaveProperty('headSha');
    expect(bodies[0]).not.toHaveProperty('defaultBranch');
    expect(recorded[0]).toMatchObject({ headSha: 'sha-head', verdict: 'pass' });
  });

  test('after a lost job is restarted, polling follows the new proof id', async () => {
    const polled: string[] = [];
    let starts = 0;
    const { provider } = providerWith({
      threadIds: ['t1'],
      proof: {
        startProof: async () => ok({ proofId: `p${++starts}`, state: 'running' }),
        pollProof: async (_threadId, proofId) => {
          polled.push(proofId);
          return proofId === 'p1' ? err('proof-not-found') : done('pass');
        },
      },
    });
    const result = await provider.regressionProof!({ rules });
    expect(result.ok).toBe(true);
    expect(polled).toEqual(['p1', 'p2']);
  });

  test('a runner restarting mid-proof is waited for, then the lost job is started again', async () => {
    const polled: string[] = [];
    let starts = 0;
    let offlineLooks = 2;
    const { provider } = providerWith({
      threadIds: ['t1'],
      proof: {
        pollMs: 1,
        startProof: async () => ok({ proofId: `p${++starts}`, state: 'running' }),
        pollProof: async (_threadId, proofId) => {
          polled.push(proofId);
          if (offlineLooks-- > 0) return err('runner unavailable: general-runner-offline');
          return proofId === 'p1' ? err('proof-not-found') : done('pass');
        },
      },
    });
    const result = await provider.regressionProof!({ rules });
    expect(result.ok).toBe(true);
    expect(polled).toEqual(['p1', 'p1', 'p1', 'p2']);
  });

  test('a runner that stays unreachable past the grace ends the wait', async () => {
    const { provider } = providerWith({
      threadIds: ['t1'],
      proof: {
        pollMs: 1,
        offlineGraceMs: 5,
        startProof: async () => ok({ proofId: 'p1', state: 'running' }),
        pollProof: async () => err('runner unavailable: general-runner-offline'),
      },
    });
    const result = await provider.regressionProof!({ rules });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('poll failed: runner unavailable: general-runner-offline');
  });

  test('an issue with a required label fails a proof that found no test', async () => {
    const proof = {
      startProof: async () => ok({ proofId: 'p1', state: 'running' }),
      pollProof: async () => done('skipped'),
    };
    const opts = { rules, requireTest: 'labels' as const, labels: ['bug'] };
    const bug = providerWith({ threadIds: ['t1'], proof, issueLabels: ['bug'] });
    expect((await bug.provider.regressionProof!(opts)).ok).toBe(false);
    const other = providerWith({ threadIds: ['t1'], proof, issueLabels: ['enhancement'] });
    expect((await other.provider.regressionProof!(opts)).ok).toBe(true);
  });
});

describe('factory action provider merge gate', () => {
  const rules = [{ globs: ['**/*.test.ts'], command: 'bun test {{files}}' }];
  const proofConfig = { rules };

  /** A provider with an open PR whose head is `head`, and a runner proving `proves`. */
  function gated(opts: {
    head?: string;
    proves?: string;
    verdict?: string;
    outcome?: FactoryMergeOutcome;
  }) {
    const merges: Array<FactoryMergeOptions | undefined> = [];
    let proofs = 0;
    const { provider } = providerWith({
      threadIds: ['t1'],
      prUrl: 'https://github.com/o/r/pull/9',
      reviews: [reviewed(opts.head ?? 'sha-head')],
      proof: {
        startProof: async () => ok({ proofId: `p${++proofs}`, state: 'running' }),
        pollProof: async () =>
          ok({
            state: 'done',
            result: { verdict: opts.verdict ?? 'pass', headSha: opts.proves ?? 'sha-head' },
          }),
      },
      github: {
        branchAhead: () => okAsync(true),
        commentOnIssue: () => okAsync(undefined),
        findPullRequest: () => okAsync(null),
        pullRequests: {
          prState: () => okAsync('open' as const),
          changedFiles: () => okAsync({ files: [], truncated: false }),
          publishReview: () => okAsync({ status: true }),
          baseDistance: () => okAsync({ behindBy: 0, aheadBy: 1 }),
          updateBranch: () => okAsync({ kind: 'updating' as const }),
          commitParents: () => okAsync([]),
          baseChanges: () => okAsync({ commits: [], files: [] }),
          queue: {
            required: () => okAsync(false),
            enqueue: () => okAsync({ kind: 'queued' as const }),
            state: () => okAsync({ kind: 'merged' as const, position: null }),
          },
          pullHead: () =>
            okAsync({ sha: opts.head ?? 'sha-head', baseRef: 'main', autoMerge: false }),
          publishProofCheck: () => okAsync(undefined),
          ciState: () => okAsync({ kind: 'green' as const }),
          merge: (_pr: unknown, options?: FactoryMergeOptions) => {
            merges.push(options);
            return okAsync(
              opts.outcome ?? {
                kind: 'merged' as const,
                method: 'squash' as const,
                branchDeleted: false,
              },
            );
          },
        },
      },
    });
    return { provider, merges, proofs: () => proofs };
  }

  test('a passing proof of the head merges that exact commit, without proving again', async () => {
    const { provider, merges, proofs } = gated({});
    expect((await provider.regressionProof!(proofConfig)).ok).toBe(true);
    const merged = await provider.merge({ regressionProof: proofConfig });
    expect(merged.ok).toBe(true);
    expect(proofs()).toBe(1);
    expect(merges[0]).toMatchObject({ sha: 'sha-head' });
  });

  test('a proof of an older commit is run again for the head before the merge', async () => {
    const { provider, merges, proofs } = gated({});
    await provider.regressionProof!(proofConfig);
    // The PR head moved after the proof step: the gate proves the new head.
    const later = gated({ head: 'sha-new', proves: 'sha-new' });
    expect((await later.provider.merge({ regressionProof: proofConfig })).ok).toBe(true);
    expect(later.proofs()).toBe(1);
    expect(later.merges[0]).toMatchObject({ sha: 'sha-new' });
    expect(proofs()).toBe(1);
    expect(merges).toHaveLength(0);
  });

  // Security audit: a run resumed at its merge forgot the flow's required checks.
  test('a merge with no wait_ci before it is held to the flow checks', async () => {
    const { provider, merges } = gated({});
    const waitCi = { requiredChecks: ['build'] };
    expect((await provider.merge({ regressionProof: proofConfig, waitCi })).ok).toBe(true);
    expect(merges[0]).toMatchObject({ requiredChecks: ['build'] });
  });

  test('a failing proof does not merge', async () => {
    const { provider, merges } = gated({ verdict: 'fail' });
    const merged = await provider.merge({ regressionProof: proofConfig });
    expect(merged.ok).toBe(false);
    expect(merged.error).toContain('Regression proof');
    expect(merges).toHaveLength(0);
  });

  test('a flow without a configured proof does not merge', async () => {
    const { provider, merges } = gated({});
    const noStep = await provider.merge({});
    expect(noStep.error).toContain('Regression proof not configured');
    const noRules = await provider.merge({ regressionProof: { rules: [] } });
    expect(noRules.ok).toBe(false);
    expect(merges).toHaveLength(0);
  });

  test('both gates opted out: still merges only the commit it checked', async () => {
    const { provider, merges } = gated({});
    const merged = await provider.merge({ requireRegressionProof: false, requireReview: false });
    expect(merged.ok).toBe(true);
    // Security audit: unpinned, a push during the wait for checks was merged unclassified.
    expect(merges[0]).toMatchObject({ sha: 'sha-head', autoMergeAtSha: true });
  });

  test('the proof opted out, the review kept: the reviewed commit is the one merged', async () => {
    const { provider, merges } = gated({});
    expect((await provider.merge({ requireRegressionProof: false })).ok).toBe(true);
    expect(merges[0]?.sha).toBe('sha-head');
  });

  test('a head that is not the proved commit is not merged', async () => {
    const { provider, merges } = gated({ head: 'sha-pr', proves: 'sha-local' });
    const merged = await provider.merge({ regressionProof: proofConfig });
    expect(merged.ok).toBe(false);
    expect(merged.error).toContain('not the proved commit');
    expect(merges).toHaveLength(0);
  });

  test('GitHub refusing the direct merge leaves the run unmerged', async () => {
    const { provider } = gated({
      outcome: { kind: 'not-mergeable', reason: 'head moved' },
    });
    const merged = await provider.merge({ regressionProof: proofConfig });
    expect(merged.ok).toBe(false);
    expect(merged.error).toContain('head moved');
  });
});

describe('factory action provider: a merge refused while a branch moved (factory-merge-fewer-bounces)', () => {
  const proofConfig = { rules: [{ globs: ['**/*.test.ts'], command: 'bun test {{files}}' }] };
  const refused: FactoryMergeOutcome = {
    kind: 'not-mergeable',
    reason: 'GitHub answered 405 to PUT /repos/o/r/pulls/9/merge (Base branch was modified)',
  };

  /**
   * A provider whose pull request head is `heads[0]`. Each refusal in
   * `refusals` is answered to one merge; `afterRefusal` then says what moved.
   */
  function racing(opts: {
    heads: string[];
    refusals: number;
    afterRefusal: (at: { head: number; behind: { by: number } }) => void;
  }) {
    const at = { head: 0, behind: { by: 0 } };
    const merges: Array<string | undefined> = [];
    const records: Array<Record<string, unknown>> = [];
    let left = opts.refusals;
    const head = () => opts.heads[Math.min(at.head, opts.heads.length - 1)];
    const { provider } = providerWith({
      threadIds: ['t1'],
      prUrl: 'https://github.com/o/r/pull/9',
      reviews: opts.heads.map(reviewed),
      record: async (patch: Record<string, unknown>) => {
        records.push(patch);
      },
      proof: {
        startProof: async () => ok({ proofId: `p${merges.length}`, state: 'running' }),
        pollProof: async () => ok({ state: 'done', result: { verdict: 'pass', headSha: head() } }),
      },
      github: {
        branchAhead: () => okAsync(true),
        commentOnIssue: () => okAsync(undefined),
        findPullRequest: () => okAsync(null),
        pullRequests: {
          prState: () => okAsync('open' as const),
          changedFiles: () => okAsync({ files: [], truncated: false }),
          publishReview: () => okAsync({ status: true }),
          baseDistance: () => okAsync({ behindBy: at.behind.by, aheadBy: 1 }),
          updateBranch: () => okAsync({ kind: 'updating' as const }),
          commitParents: () => okAsync([]),
          baseChanges: () => okAsync({ commits: [], files: [] }),
          queue: {
            required: () => okAsync(false),
            enqueue: () => okAsync({ kind: 'queued' as const }),
            state: () => okAsync({ kind: 'merged' as const, position: null }),
          },
          pullHead: () => okAsync({ sha: head(), baseRef: 'main', autoMerge: false }),
          publishProofCheck: () => okAsync(undefined),
          ciState: () => okAsync({ kind: 'green' as const }),
          merge: (_pr: unknown, options?: FactoryMergeOptions) => {
            merges.push(options?.sha);
            if (left > 0) {
              left -= 1;
              opts.afterRefusal(at);
              return okAsync(refused);
            }
            return okAsync({
              kind: 'merged' as const,
              method: 'squash' as const,
              branchDeleted: false,
            });
          },
        },
      },
    });
    return { provider, merges, records };
  }

  const parked = (records: Array<Record<string, unknown>>) =>
    records.filter((patch) => patch.state === 'waiting_human');

  test('the head moved: the new head is proved and merged, and the run never waits for a person', async () => {
    const { provider, merges, records } = racing({
      heads: ['sha-1', 'sha-2'],
      refusals: 1,
      afterRefusal: (at) => {
        at.head += 1;
      },
    });
    const merged = await provider.merge({ regressionProof: proofConfig });
    expect(merged.ok).toBe(true);
    expect(merges).toEqual(['sha-1', 'sha-2']);
    expect(parked(records)).toHaveLength(0);
  });

  test('three refusals with a branch moved each time park the run saying so', async () => {
    const { provider, merges, records } = racing({
      heads: ['sha-1', 'sha-2', 'sha-3', 'sha-4'],
      refusals: 3,
      afterRefusal: (at) => {
        at.head += 1;
      },
    });
    const merged = await provider.merge({ regressionProof: proofConfig });
    expect(merged.ok).toBe(false);
    expect(merged.error).toContain(`refused the merge ${MAX_STALE_MERGES} times`);
    expect(merges).toEqual(['sha-1', 'sha-2', 'sha-3']);
    expect(parked(records)).toEqual([
      { state: 'waiting_human', failureReason: MERGE_HOLD_REASONS.baseMoving },
    ]);
  });

  test('a refusal with neither branch moved is not tried again', async () => {
    const { provider, merges } = racing({
      heads: ['sha-1'],
      refusals: 1,
      afterRefusal: () => undefined,
    });
    const merged = await provider.merge({ regressionProof: proofConfig });
    expect(merged.ok).toBe(false);
    expect(merged.error).toContain('Base branch was modified');
    expect(merges).toEqual(['sha-1']);
  });
});

describe('factory action provider "no change" outcome', () => {
  function noPr(branchAhead: ResultAsync<boolean, HostCallError>, kept: KeptWorktree[] = []) {
    const comments: string[] = [];
    const records: Array<Record<string, unknown>> = [];
    let removed = 0;
    let released = 0;
    const { provider } = providerWith({
      threadIds: ['t1'],
      releaseIssue: async () => {
        released++;
      },
      lastThreadMessage: async () => 'The bug is already fixed on main.',
      removeUnchangedWorktrees: async () => {
        removed++;
        return kept;
      },
      github: {
        findPullRequest: () => okAsync(null),
        branchAhead: () => branchAhead,
        commentOnIssue: (_reader: unknown, _issue: number, body: string) => {
          comments.push(body);
          return okAsync(undefined);
        },
        pullRequests: {
          prState: () => okAsync('open' as const),
          changedFiles: () => okAsync({ files: [], truncated: false }),
          publishReview: () => okAsync({ status: true }),
          baseDistance: () => okAsync({ behindBy: 0, aheadBy: 1 }),
          updateBranch: () => okAsync({ kind: 'updating' as const }),
          commitParents: () => okAsync([]),
          baseChanges: () => okAsync({ commits: [], files: [] }),
          queue: {
            required: () => okAsync(false),
            enqueue: () => okAsync({ kind: 'queued' as const }),
            state: () => okAsync({ kind: 'merged' as const, position: null }),
          },
          pullHead: () => okAsync({ sha: 'sha-head', baseRef: 'main', autoMerge: false }),
          publishProofCheck: () => okAsync(undefined),
          ciState: () => okAsync({ kind: 'green' as const }),
          merge: () =>
            okAsync({ kind: 'merged' as const, method: 'squash' as const, branchDeleted: false }),
        },
      },
      record: async (input) => {
        records.push({ ...input });
      },
    });
    return { provider, comments, records, removed: () => removed, released: () => released };
  }

  // Issue #236 (an index issue): the agent rightly changed nothing, and the run
  // stayed "waiting for you" at the pull-request step as if it had failed.
  test('no pull request, no commits, nothing left behind: comment, clean up, end as no_change', async () => {
    const { provider, comments, records, removed, released } = noPr(
      okAsync<boolean, HostCallError>(false),
    );
    const result = await provider.createPr({ cwd: '', title: 'Fix it' });
    expect(result.ok).toBe(false);
    expect(result.metadata).toMatchObject({ outcome: 'no_change' });
    expect(comments).toEqual([`${NO_CHANGE_LINE}\n\nThe bug is already fixed on main.`]);
    expect(removed()).toBe(1);
    // The issue goes back to a person, and the run is over without a failure.
    expect(released()).toBe(1);
    expect(records).toContainEqual({ state: 'no_change', failureReason: null });
    expect(records).not.toContainEqual(expect.objectContaining({ state: 'waiting_human' }));
  });

  // Issue #229: the agent ended its turn before committing; the cleanup removed
  // its 85 edited files. The checkout is kept and the comment says where it is.
  test('a checkout with uncommitted work is kept, named in the comment, and waits for a person', async () => {
    const { provider, comments, records, released } = noPr(okAsync<boolean, HostCallError>(false), [
      { threadId: 't1', worktreePath: '/srv/wt/t1', dirtyFileCount: 85, unpushedCommitCount: 1 },
    ]);
    const result = await provider.createPr({ cwd: '', title: 'Fix it' });
    expect(result.metadata).toMatchObject({ outcome: 'no_change' });
    expect(comments).toHaveLength(1);
    expect(comments[0]).toStartWith(NO_CHANGE_LINE);
    expect(comments[0]).toContain('85 uncommitted file(s) and 1 unpushed commit(s)');
    expect(comments[0]).toContain('/srv/wt/t1');
    expect(records).toContainEqual({ state: 'waiting_human', failureReason: 'no change' });
    // Still in the factory's hands: its label stays.
    expect(released()).toBe(0);
  });

  // Issue #542: the agent committed, then ended its turn before pushing.
  test('a checkout with only unpushed commits waits as "not pushed"', async () => {
    const { provider, comments, records, released } = noPr(okAsync<boolean, HostCallError>(false), [
      { threadId: 't1', worktreePath: '/srv/wt/t1', dirtyFileCount: 0, unpushedCommitCount: 1 },
    ]);
    await provider.createPr({ cwd: '', title: 'Fix it' });
    expect(comments[0]).toContain('1 unpushed commit(s)');
    expect(records).toContainEqual({ state: 'waiting_human', failureReason: 'not pushed' });
    expect(released()).toBe(0);
  });

  test('no pull request but commits ahead: the agent did not open one (an error, no comment)', async () => {
    const { provider, comments, records } = noPr(okAsync<boolean, HostCallError>(true));
    const result = await provider.createPr({ cwd: '', title: 'Fix it' });
    expect(result.error).toContain('No open pull request');
    expect(comments).toHaveLength(0);
    expect(records).toHaveLength(0);
  });

  test('an unreadable branch is not taken for "no change"', async () => {
    const { provider, comments } = noPr(
      errAsync<boolean, HostCallError>({
        kind: 'transient' as const,
        message: 'GitHub answered 500',
      }),
    );
    const result = await provider.createPr({ cwd: '', title: 'Fix it' });
    expect(result.error).toContain('No open pull request');
    expect(comments).toHaveLength(0);
  });
});

describe('factory action provider regression proof outcomes', () => {
  const rules = [{ globs: ['**/*.test.ts'], command: 'bun test {{files}}' }];

  function proving(result: Record<string, unknown>, over: { stopped?: boolean } = {}) {
    const bodies: Array<Record<string, unknown>> = [];
    const cancelled: string[] = [];
    const controller = new AbortController();
    const { provider } = providerWith({
      threadIds: ['t1'],
      signal: controller.signal,
      proof: {
        startProof: async (_threadId, body) => {
          bodies.push(body);
          if (over.stopped) controller.abort();
          return ok({ proofId: 'p1', state: 'running' });
        },
        pollProof: async () => ok({ state: 'done', result }),
        cancelProof: async (_threadId, proofId) => {
          cancelled.push(proofId);
        },
      },
    });
    return { provider, bodies, cancelled };
  }

  test('a test the agent can fix is "failed" (retried); an environment failure is "unavailable"', async () => {
    const test = await proving({
      verdict: 'fail',
      failureKind: 'test',
      finding: 'pass on the base',
    }).provider.regressionProof!({ rules });
    expect(test.error).toStartWith('Regression proof failed: pass on the base');
    const env = await proving({
      verdict: 'fail',
      failureKind: 'environment',
      finding: 'Setup failed',
    }).provider.regressionProof!({ rules });
    expect(env.error).toStartWith('Regression proof unavailable: Setup failed');
  });

  test("a missing required test is the agent's to fix", async () => {
    const result = await proving({ verdict: 'skipped' }).provider.regressionProof!({ rules });
    expect(result.error).toStartWith('Regression proof failed: no regression test');
  });

  test('the setup command reaches the runner', async () => {
    const { provider, bodies } = proving({ verdict: 'pass', headSha: 'sha' });
    await provider.regressionProof!({ rules, setupCommand: 'bun install --frozen-lockfile' });
    expect(bodies[0]).toMatchObject({ setupCommand: 'bun install --frozen-lockfile' });
  });

  test('a stopped run stops the proof on the runner', async () => {
    const { provider, cancelled } = proving({ verdict: 'pass' }, { stopped: true });
    const result = await provider.regressionProof!({ rules });
    expect(result.error).toContain('stopped');
    expect(cancelled).toEqual(['p1']);
  });

  test('an unreadable runner result is not a verdict', async () => {
    const result = await proving({ verdict: 'maybe' }).provider.regressionProof!({ rules });
    expect(result.error).toStartWith('Regression proof unavailable');
  });

  test('every issue needs a test by default, except those with an exempt label', () => {
    expect(regressionTestRequired({}, [])).toBe(true);
    expect(regressionTestRequired({ exemptLabels: ['docs', 'chore'] }, ['docs'])).toBe(false);
    expect(regressionTestRequired({ requireTest: 'never' }, [])).toBe(false);
    expect(regressionTestRequired({ requireTest: 'labels', labels: ['bug'] }, ['bug'])).toBe(true);
    expect(regressionTestRequired({ requireTest: 'labels', labels: ['bug'] }, [])).toBe(false);
    expect(
      regressionTestRequired({ requireTest: 'labels', labels: ['bug'], exemptLabels: ['docs'] }, [
        'bug',
        'docs',
      ]),
    ).toBe(false);
  });
});

describe('the recorded proof says whether it allows a merge (factory-merge-gate D5)', () => {
  const rules = [{ globs: ['**/*.test.ts'], command: 'bun test {{files}}' }];

  /** The regression proofs the run recorded after proving `verdict`. */
  async function recorded(verdict: string, opts: { requireTest?: 'never' } = {}) {
    const proofs: unknown[] = [];
    const { provider } = providerWith({
      threadIds: ['t1'],
      record: async (input) => {
        if (input.regressionProof) proofs.push(input.regressionProof);
      },
      proof: {
        startProof: async () => ok({ proofId: 'p1', state: 'running' }),
        pollProof: async () =>
          ok({ state: 'done', result: { verdict, headSha: 'sha-head', failureKind: 'test' } }),
      },
    });
    await provider.regressionProof!({ rules, ...opts });
    return proofs;
  }

  test('a pass allows it', async () => {
    expect(await recorded('pass')).toMatchObject([{ verdict: 'pass', allowsMerge: true }]);
  });

  test('a skip allows it only when the issue needs no test', async () => {
    expect(await recorded('skipped', { requireTest: 'never' })).toMatchObject([
      { verdict: 'skipped', allowsMerge: true },
    ]);
    expect(await recorded('skipped')).toMatchObject([{ verdict: 'skipped', allowsMerge: false }]);
  });

  test('a fail does not', async () => {
    expect(await recorded('fail')).toMatchObject([{ verdict: 'fail', allowsMerge: false }]);
  });

  test('a stored skip reused when no test is needed is recorded as allowing it', async () => {
    const proofs: unknown[] = [];
    const { provider } = providerWith({
      threadIds: ['t1'],
      prUrl: 'https://github.com/o/r/pull/9',
      record: async (input) => {
        if (input.regressionProof) proofs.push(input.regressionProof);
      },
      storedProof: { headSha: 'sha-head', verdict: 'skipped', ranAt: '2026-11-30T00:00:00.000Z' },
      proof: {
        startProof: async () => {
          throw new Error('a reused proof does not run');
        },
        pollProof: async () => ok({ state: 'done', result: { verdict: 'pass' } }),
      },
    });
    const result = await provider.regressionProof!({ rules, requireTest: 'never' });
    expect(result).toMatchObject({ ok: true, metadata: { reused: true } });
    expect(proofs.at(0)).toMatchObject({ headSha: 'sha-head', allowsMerge: true });
  });
});

describe('factory action provider proof counters (task 4.7)', () => {
  const rules = [{ globs: ['**/*.test.ts'], command: 'bun test {{files}}' }];
  const metricSpy = spyOn(telemetry, 'metric');
  // Earlier tests in this file emit metrics too: count only this test's.
  beforeEach(() => metricSpy.mockClear());

  /** The `factory.integration_event` events emitted so far. */
  const events = () =>
    metricSpy.mock.calls
      .filter(([name]) => name === 'factory.integration_event')
      .map(
        ([, , options]) => (options as { attributes?: Record<string, string> }).attributes?.event,
      );

  const proving = (verdict: string) =>
    providerWith({
      threadIds: ['t1'],
      proof: {
        startProof: async () => ok({ proofId: 'p1', state: 'running' }),
        pollProof: async () => ok({ state: 'done', result: { verdict, failureKind: 'test' } }),
      },
    }).provider;

  test('each proof verdict is counted once', async () => {
    await proving('pass').regressionProof!({ rules });
    await proving('fail').regressionProof!({ rules });
    await proving('skipped').regressionProof!({ rules, requireTest: 'never' });
    expect(events()).toEqual([
      'regression_proof_pass',
      'regression_proof_fail',
      'regression_proof_skipped',
    ]);
  });

  test('a missing required test counts as a failed proof', async () => {
    await proving('skipped').regressionProof!({ rules });
    expect(events()).toEqual(['regression_proof_fail']);
  });

  // Openspec factory-gate-outcomes: each proof is the regression proof gate deciding.
  test('each proof verdict, and a reused proof, is recorded as a gate decision', async () => {
    const gates: unknown[] = [];
    const gateDecided = async (decision: unknown) => {
      gates.push(decision);
    };
    const run = (verdict: string, requireTest?: 'never') =>
      providerWith({
        threadIds: ['t1'],
        gateDecided,
        proof: {
          startProof: async () => ok({ proofId: 'p1', state: 'running' }),
          pollProof: async () => ok({ state: 'done', result: { verdict, failureKind: 'test' } }),
        },
      }).provider.regressionProof!({ rules, ...(requireTest && { requireTest }) });
    await run('pass');
    await run('fail');
    await providerWith({
      threadIds: ['t1'],
      prUrl: 'https://github.com/o/r/pull/9',
      gateDecided,
      storedProof: { headSha: 'sha-head', verdict: 'skipped', ranAt: '2026-11-30T00:00:00.000Z' },
      proof: {
        startProof: async () => {
          throw new Error('a reused proof does not run');
        },
        pollProof: async () => ok({ state: 'done', result: { verdict: 'pass' } }),
      },
    }).provider.regressionProof!({ rules, requireTest: 'never' });
    expect(gates).toEqual([
      { gate: 'regression_proof', headSha: null, outcome: 'pass', reason: 'pass' },
      { gate: 'regression_proof', headSha: null, outcome: 'fail', reason: 'fail' },
      { gate: 'regression_proof', headSha: 'sha-head', outcome: 'waived', reason: 'reused' },
    ]);
  });

  test('"no change" is counted', async () => {
    const { provider } = providerWith({
      threadIds: ['t1'],
      github: {
        findPullRequest: () => okAsync(null),
        branchAhead: () => okAsync(false),
        commentOnIssue: () => okAsync(undefined),
        pullRequests: {
          prState: () => okAsync('open' as const),
          changedFiles: () => okAsync({ files: [], truncated: false }),
          publishReview: () => okAsync({ status: true }),
          baseDistance: () => okAsync({ behindBy: 0, aheadBy: 1 }),
          updateBranch: () => okAsync({ kind: 'updating' as const }),
          commitParents: () => okAsync([]),
          baseChanges: () => okAsync({ commits: [], files: [] }),
          queue: {
            required: () => okAsync(false),
            enqueue: () => okAsync({ kind: 'queued' as const }),
            state: () => okAsync({ kind: 'merged' as const, position: null }),
          },
          pullHead: () => okAsync({ sha: 'sha-head', baseRef: 'main', autoMerge: false }),
          publishProofCheck: () => okAsync(undefined),
          ciState: () => okAsync({ kind: 'green' as const }),
          merge: () =>
            okAsync({ kind: 'merged' as const, method: 'squash' as const, branchDeleted: false }),
        },
      },
    });
    await provider.createPr({ cwd: '', title: 'Fix it' });
    expect(events()).toEqual(['no_change']);
  });
});

// Openspec factory-change-kinds: what is proved depends on the kind of change.
describe('factory action provider: the proof of each kind of change', () => {
  const rules = [{ globs: ['**/*.test.ts'], command: 'bun test {{files}}' }];
  const opts: RegressionProofOpts = { rules, changeKinds: ['tests', 'cleanup'] };
  const changed = (path: string): PullRequestFile => ({
    path,
    status: 'modified',
    additions: 1,
    deletions: 1,
    patch: '@@ -1 +1 @@\n-const a = 1;\n+const a = 2;',
  });
  const onlyTest = [changed('src/a.test.ts')];
  const withCode = [changed('src/a.test.ts'), changed('src/a.ts')];

  function proving(script: {
    kind?: FactoryChangeKind;
    files?: PullRequestFile[];
    result?: Record<string, unknown>;
    storedProof?: StepTestHost['storedProof'];
  }) {
    const asked: Record<string, unknown>[] = [];
    const recorded: Record<string, unknown>[] = [];
    const gates: unknown[] = [];
    const checks: FactoryProofCheck[] = [];
    const merges: unknown[] = [];
    let kind = script.kind ?? 'behavior';
    const github = defaultGithub();
    const { provider } = providerWith({
      threadIds: ['t1'],
      prUrl: 'https://github.com/o/r/pull/9',
      changeKind: async () => kind,
      storedProof: script.storedProof,
      proof: {
        startProof: async (_threadId, body) => {
          asked.push(body);
          return ok({ proofId: `p${asked.length}`, state: 'running' });
        },
        pollProof: async () =>
          ok({
            state: 'done',
            result: {
              verdict: 'pass',
              headSha: 'sha-head',
              mode: asked.at(-1)?.mode ?? 'regression',
              ...script.result,
            },
          }),
      },
      record: async (update) => {
        recorded.push({ ...update });
      },
      gateDecided: async (decision) => {
        gates.push(decision);
      },
      github: {
        ...github,
        pullRequests: {
          ...github.pullRequests,
          changedFiles: () => okAsync({ files: script.files ?? onlyTest, truncated: false }),
          publishProofCheck: (_pr: unknown, check: FactoryProofCheck) => {
            checks.push(check);
            return okAsync(undefined);
          },
          merge: (_pr: unknown, options?: FactoryMergeOptions) => {
            merges.push(options);
            return okAsync({
              kind: 'merged' as const,
              method: 'squash' as const,
              branchDeleted: false,
            });
          },
        },
      },
    });
    return {
      provider,
      asked,
      recorded,
      gates,
      checks,
      merges,
      proofs: () => recorded.flatMap((update) => update.regressionProof ?? []),
      setKind: (next: FactoryChangeKind) => {
        kind = next;
      },
    };
  }

  test('a change to tests runs them five times on the head, and says no more than that', async () => {
    const run = proving({ kind: 'tests' });
    expect((await run.provider.regressionProof!(opts)).ok).toBe(true);
    expect(run.asked).toMatchObject([{ mode: 'head-only', headRuns: 5 }]);
    expect(run.proofs()[0]).toMatchObject({ kind: 'tests', verdict: 'pass' });
    expect(run.checks[0]).toMatchObject({
      conclusion: 'success',
      title: 'Only tests changed: they pass 5 times',
    });
    expect(run.checks[0]!.summary).toContain('does not show that they catch a bug');
    expect(run.gates).toContainEqual(
      expect.objectContaining({ gate: 'regression_proof', outcome: 'pass', reason: 'tests' }),
    );
  });

  test('a cleanup without a changed test is skipped, and may merge', async () => {
    const run = proving({
      kind: 'cleanup',
      files: [changed('src/a.ts')],
      result: { verdict: 'skipped' },
    });
    expect((await run.provider.regressionProof!(opts)).ok).toBe(true);
    expect(run.asked).toMatchObject([{ mode: 'head-only', headRuns: 2 }]);
    expect(run.checks[0]).toMatchObject({
      conclusion: 'success',
      title: 'Cleanup: no regression test needed',
    });
    expect((await run.provider.merge({ regressionProof: opts })).ok).toBe(true);
    expect(run.merges).toHaveLength(1);
  });

  test('a change of behavior without a test still fails', async () => {
    const run = proving({ files: [changed('src/a.ts')], result: { verdict: 'skipped' } });
    expect((await run.provider.regressionProof!(opts)).ok).toBe(false);
    expect(run.asked[0]).not.toHaveProperty('mode');
  });

  test('a kind the files do not support runs the strict proof, and its finding says why', async () => {
    const run = proving({
      kind: 'tests',
      files: withCode,
      result: { verdict: 'fail', failureKind: 'test', finding: 'The tests pass on the base' },
    });
    const result = await run.provider.regressionProof!(opts);
    expect(run.asked[0]).not.toHaveProperty('mode');
    expect(result.ok).toBe(false);
    expect(result.error).toContain('The tests pass on the base');
    expect(result.error).toContain('it changes src/a.ts');
    expect(run.proofs()[0]).toMatchObject({ kind: 'behavior', verdict: 'fail' });
  });

  test('a refused kind is explained when the strict proof passes, run now or reused', async () => {
    const why = 'it changes src/a.ts';
    const ran = proving({ kind: 'tests', files: withCode, result: { mode: 'regression' } });
    expect((await ran.provider.regressionProof!(opts)).ok).toBe(true);
    expect(ran.proofs()[0]).toMatchObject({
      kind: 'behavior',
      verdict: 'pass',
      finding: expect.stringContaining(why),
    });
    expect(ran.checks[0]!.summary).toContain(why);

    const storedProof = {
      headSha: 'sha-head',
      verdict: 'pass' as const,
      kind: 'behavior' as const,
      allowsMerge: true,
      ranAt: '2026-12-25T00:00:00.000Z',
    };
    const reused = proving({ kind: 'tests', files: withCode, storedProof });
    expect((await reused.provider.regressionProof!(opts)).ok).toBe(true);
    expect(reused.asked).toEqual([]);
    expect(reused.proofs()[0]).toMatchObject({ finding: expect.stringContaining(why) });
  });

  test('a kind the flow does not allow runs the strict proof', async () => {
    const run = proving({ kind: 'cleanup', files: withCode });
    await run.provider.regressionProof!({ rules });
    expect(run.asked[0]).not.toHaveProperty('mode');
    expect(run.proofs()[0]).toMatchObject({ kind: 'behavior' });
  });

  test('an older runner that names no mode ran the strict proof', async () => {
    const run = proving({ kind: 'tests', result: { mode: undefined } });
    await run.provider.regressionProof!(opts);
    expect(run.proofs()[0]).toMatchObject({ kind: 'behavior' });
    expect(run.checks[0]!.title).toBe('The changed tests catch the bug');
  });

  test('only tests changed for a behavior: the runner is not asked and the run waits', async () => {
    const run = proving({});
    const result = await run.provider.regressionProof!(opts);
    expect(result).toMatchObject({
      ok: false,
      metadata: { outcome: 'held', reason: 'only tests changed' },
    });
    // The flows' retry reads this prefix: it must not send the implementer back.
    expect(result.error).not.toContain('Regression proof failed');
    expect(run.asked).toEqual([]);
    expect(run.recorded).toContainEqual({
      state: 'waiting_human',
      failureReason: 'only tests changed',
    });
    expect(run.gates).toContainEqual({
      gate: 'regression_proof',
      headSha: 'sha-head',
      outcome: 'hold',
      reason: 'only tests changed',
    });
  });

  test('a stored proof is reused for its kind only', async () => {
    const storedProof = {
      headSha: 'sha-head',
      verdict: 'pass' as const,
      kind: 'tests' as const,
      ranAt: '2026-12-25T00:00:00.000Z',
    };
    const same = proving({ kind: 'tests', storedProof });
    expect((await same.provider.regressionProof!(opts)).ok).toBe(true);
    expect(same.asked).toEqual([]);

    const other = proving({ kind: 'cleanup', storedProof });
    expect((await other.provider.regressionProof!(opts)).ok).toBe(true);
    expect(other.asked).toHaveLength(1);
  });

  test('a kind corrected to behavior before the merge is proved again there', async () => {
    const run = proving({ kind: 'cleanup', files: withCode });
    await run.provider.regressionProof!(opts);
    run.setKind('behavior');
    await run.provider.merge({ regressionProof: opts });
    expect(run.asked).toHaveLength(2);
    expect(run.asked[1]).not.toHaveProperty('mode');
  });
});

describe('factory action provider: the proof check (task 4.4)', () => {
  const rules = [{ globs: ['**/*.test.ts'], command: 'bun test {{files}}' }];

  /** `publishFails`: always, or only the first `n` tries. */
  function publishing(result: Record<string, unknown>, publishFails: boolean | number = false) {
    let failures = publishFails === true ? Infinity : Number(publishFails);
    const checks: FactoryProofCheck[] = [];
    const merges: Array<FactoryMergeOptions | undefined> = [];
    const { provider } = providerWith({
      threadIds: ['t1'],
      prUrl: 'https://github.com/o/r/pull/9',
      proof: {
        startProof: async () => ok({ proofId: 'p1', state: 'running' }),
        pollProof: async () => ok({ state: 'done', result: { headSha: 'sha-head', ...result } }),
      },
      github: {
        findPullRequest: () => okAsync(null),
        branchAhead: () => okAsync(true),
        commentOnIssue: () => okAsync(undefined),
        pullRequests: {
          prState: () => okAsync('open' as const),
          changedFiles: () => okAsync({ files: [], truncated: false }),
          publishReview: () => okAsync({ status: true }),
          baseDistance: () => okAsync({ behindBy: 0, aheadBy: 1 }),
          updateBranch: () => okAsync({ kind: 'updating' as const }),
          commitParents: () => okAsync([]),
          baseChanges: () => okAsync({ commits: [], files: [] }),
          queue: {
            required: () => okAsync(false),
            enqueue: () => okAsync({ kind: 'queued' as const }),
            state: () => okAsync({ kind: 'merged' as const, position: null }),
          },
          pullHead: () => okAsync({ sha: 'sha-head', baseRef: 'main', autoMerge: false }),
          publishProofCheck: (_pr: unknown, check: FactoryProofCheck) => {
            checks.push(check);
            return failures-- > 0
              ? errAsync({ kind: 'not-installed' as const, message: 'checks: write not accepted' })
              : okAsync(undefined);
          },
          ciState: () => okAsync({ kind: 'green' as const }),
          merge: (_pr: unknown, options?: FactoryMergeOptions) => {
            merges.push(options);
            return okAsync({
              kind: 'merged' as const,
              method: 'squash' as const,
              branchDeleted: false,
            });
          },
        },
      },
    });
    return { provider, checks, merges };
  }

  test('every verdict is published on its commit: success only when it allows a merge', async () => {
    const cases: Array<[Record<string, unknown>, Partial<RegressionProofOpts>, string]> = [
      [{ verdict: 'pass', outputTail: '(fail) catches it' }, {}, 'success'],
      [{ verdict: 'fail', failureKind: 'test', finding: 'pass on the base' }, {}, 'failure'],
      [{ verdict: 'skipped' }, { requireTest: 'never' }, 'success'],
      [{ verdict: 'skipped' }, {}, 'failure'],
    ];
    for (const [result, opts, conclusion] of cases) {
      const { provider, checks } = publishing(result);
      await provider.regressionProof!({ rules, ...opts });
      expect(checks).toHaveLength(1);
      expect(checks[0]).toMatchObject({ headSha: 'sha-head', conclusion });
    }
    const { provider, checks } = publishing({ verdict: 'pass', outputTail: '(fail) catches it' });
    await provider.regressionProof!({ rules });
    expect(checks[0]!.summary).toContain('(fail) catches it');
  });

  test('a check that cannot be published does not fail the proof, but rules out auto-merge', async () => {
    const { provider, merges } = publishing({ verdict: 'pass' }, true);
    expect((await provider.regressionProof!({ rules })).ok).toBe(true);
    expect((await provider.merge({ regressionProof: { rules } })).ok).toBe(true);
    expect(merges[0]).toMatchObject({ sha: 'sha-head', autoMergeWhenHeld: false });
  });

  test('a check that failed to publish is published again at the merge, which may then auto-merge', async () => {
    const { provider, merges, checks } = publishing({ verdict: 'pass' }, 1);
    await provider.regressionProof!({ rules });
    await provider.merge({ regressionProof: { rules } });
    // Two tries of the same proof (the fake records every try), no second proof run.
    expect(checks).toMatchObject([{ headSha: 'sha-head' }, { headSha: 'sha-head' }]);
    expect(merges[0]).toMatchObject({ sha: 'sha-head', autoMergeWhenHeld: true });
  });

  test('a published check lets the merge auto-merge where GitHub holds it', async () => {
    const { provider, merges } = publishing({ verdict: 'pass' });
    await provider.regressionProof!({ rules });
    await provider.merge({ regressionProof: { rules } });
    expect(merges[0]).toMatchObject({ sha: 'sha-head', autoMergeWhenHeld: true });
  });
});

describe('factory action provider: a head that merged the base after the review', () => {
  /**
   * The run reviewed `sha-reviewed`; the pull request's head is now
   * `sha-merge`, whose parents are `parents`. Nothing carried the review to it
   * (the merge lane's step ended before the checks on the merge were green).
   */
  function resumed(parents: string[], over: Partial<StepTestHost> = {}) {
    const merges: Array<FactoryMergeOptions | undefined> = [];
    const recorded: Array<{
      reviews?: ReadonlyArray<{ sha: string }>;
      state?: string;
      failureReason?: string | null;
    }> = [];
    const { provider } = providerWith({
      ...over,
      threadIds: ['t1'],
      prUrl: 'https://github.com/o/r/pull/9',
      reviews: [reviewed('sha-reviewed')],
      record: async (patch: {
        reviews?: ReadonlyArray<{ sha: string }>;
        state?: string;
        failureReason?: string | null;
      }) => {
        recorded.push(patch);
      },
      github: {
        branchAhead: () => okAsync(true),
        commentOnIssue: () => okAsync(undefined),
        findPullRequest: () => okAsync(null),
        pullRequests: {
          prState: () => okAsync('open' as const),
          changedFiles: () => okAsync({ files: [], truncated: false }),
          publishReview: () => okAsync({ status: true }),
          // Up to date, and the second parent is a commit of the base branch.
          baseDistance: () => okAsync({ behindBy: 0, aheadBy: 0 }),
          updateBranch: () => okAsync({ kind: 'updating' as const }),
          commitParents: () => okAsync(parents),
          baseChanges: () => okAsync({ commits: [], files: [] }),
          queue: {
            required: () => okAsync(false),
            enqueue: () => okAsync({ kind: 'queued' as const }),
            state: () => okAsync({ kind: 'merged' as const, position: null }),
          },
          integrationFor: cleanMergeHost().integrationFor,
          pullHead: () => okAsync({ sha: 'sha-merge', baseRef: 'main', autoMerge: false }),
          publishProofCheck: () => okAsync(undefined),
          ciState: () => okAsync({ kind: 'green' as const }),
          merge: (_pr: unknown, options?: FactoryMergeOptions) => {
            merges.push(options);
            return okAsync({
              kind: 'merged' as const,
              method: 'squash' as const,
              branchDeleted: false,
            });
          },
        },
      },
    });
    return { provider, merges, recorded };
  }

  test('a base merge of the reviewed commit keeps its review and merges', async () => {
    const { provider, merges, recorded } = resumed(['sha-reviewed', 'sha-base']);
    const merged = await provider.merge({ requireRegressionProof: false });
    expect(merged.error).toBeUndefined();
    expect(merged.ok).toBe(true);
    expect(merges[0]?.sha).toBe('sha-merge');
    const stored = recorded.flatMap((patch) => patch.reviews ?? []);
    expect(stored.map((review) => review.sha)).toContain('sha-merge');
  });

  test('a pull request with comments not acted on is not merged (factory-pr-comments)', async () => {
    const { provider, merges, recorded } = resumed(['sha-reviewed', 'sha-base'], {
      unhandledComments: async () => true,
    });
    const merged = await provider.merge({ requireRegressionProof: false });
    expect(merged.ok).toBe(false);
    expect(merged.error).toContain('review comments');
    expect(merges).toHaveLength(0);
    expect(recorded).toContainEqual(
      expect.objectContaining({ state: 'waiting_human', failureReason: 'pull request comments' }),
    );
  });

  test('a head that is not a merge of the reviewed commit still has no review', async () => {
    const { provider, merges } = resumed(['sha-other', 'sha-base']);
    const merged = await provider.merge({ requireRegressionProof: false });
    expect(merged.ok).toBe(false);
    expect(merged.error).toContain('has no review');
    expect(merges).toHaveLength(0);
  });
});

describe('what the merge waits on, for the board (issue #619, openspec factory-run-waits)', () => {
  test('a merge that finds checks still running records them, and clears the record after', async () => {
    const written: Array<Record<string, unknown>> = [];
    let merges = 0;
    const ciStates = [
      { kind: 'green' as const },
      { kind: 'pending' as const, checks: ['security'] },
      { kind: 'green' as const },
    ];
    let looks = 0;
    const github = defaultGithub();
    const { provider } = providerWith({
      threadIds: ['t1'],
      prUrl: 'https://github.com/o/r/pull/9',
      record: async (update: Record<string, unknown>) => {
        written.push({ ...update });
      },
      github: {
        ...github,
        pullRequests: {
          ...github.pullRequests,
          ciState: () => okAsync(ciStates[Math.min(looks++, ciStates.length - 1)]!),
          // GitHub reports the head's checks still running at the first merge.
          merge: () => {
            merges += 1;
            return okAsync(
              merges === 1
                ? { kind: 'not-green' as const, ci: { kind: 'pending' as const } }
                : { kind: 'merged' as const, method: 'squash' as const, branchDeleted: false },
            );
          },
        },
      },
    });
    // `wait_ci` sets how often a merge looks at pending checks.
    expect((await provider.waitCi({ intervalMs: 1 })).ok).toBe(true);

    const merged = await provider.merge({ requireRegressionProof: false, requireReview: false });

    expect(merged.ok).toBe(true);
    const waits = written.flatMap((update) => ('mergeWait' in update ? [update.mergeWait] : []));
    // Cleared on entering `merge`, the running check while it waits, cleared after.
    expect(waits).toEqual([null, { kind: 'ci', pendingChecks: ['security'] }, null]);
  });

  test('a wait_ci whose read GitHub refuses says it waits for GitHub, cleared at the next look (#771)', async () => {
    const written: Array<Record<string, unknown>> = [];
    const refused = {
      kind: 'github-error' as const,
      failure: 'rate-limited' as const,
      message: 'used up',
      resetAt: '2026-12-16T04:00:00.000Z',
    };
    let looks = 0;
    const github = defaultGithub();
    const { provider } = providerWith({
      threadIds: ['t1'],
      prUrl: 'https://github.com/o/r/pull/9',
      record: async (update: Record<string, unknown>) => {
        written.push({ ...update });
      },
      github: {
        ...github,
        pullRequests: {
          ...github.pullRequests,
          ciState: () => (looks++ === 0 ? errAsync(refused) : okAsync({ kind: 'green' as const })),
        },
      },
    });

    expect((await provider.waitCi({ intervalMs: 1 })).ok).toBe(true);

    const waits = written.flatMap((update) => ('mergeWait' in update ? [update.mergeWait] : []));
    expect(waits).toEqual([
      { kind: 'github', cause: 'rate-limited', resetAt: '2026-12-16T04:00:00.000Z' },
      null,
    ]);
  });
});

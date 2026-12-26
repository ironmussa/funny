/**
 * The step capabilities a flow attempt builds from the flow runs' host ports
 * (openspec factory-step-capabilities, D7): every runner call is made for the
 * run's enabler, and a feature the host or the factory lacks is `null`.
 */
import { describe, expect, test } from 'bun:test';

import { ok, okAsync } from 'neverthrow';

import type {
  FlowRunsContext,
  RunAttempt,
} from '../../../services/factory/engine/factory-flow-runs-provider.js';
import type { FactoryFlowRunsDeps } from '../../../services/factory/engine/factory-flow-runs-support.js';
import { buildStepCapabilities } from '../../../services/factory/engine/factory-step-capabilities/build.js';
import type { FactoryRunView } from '../../../services/factory/runs/index.js';

const scope = {
  runId: 'r1',
  userId: 'alice',
  projectId: 'p1',
  repo: 'o/r',
  mode: 'worktree' as const,
  issueNumber: 7,
  issueTitle: 'Fix it',
  branch: 'factory/issue-7-r1',
};

/** Each runner call, with the user it was made for. */
type Call = [what: string, userId: string, ...rest: unknown[]];

function hostWith(over: Partial<FactoryFlowRunsDeps> = {}) {
  const calls: Call[] = [];
  const deps: FactoryFlowRunsDeps = {
    runs: {
      get: async () => ok({ id: 'r1', threadIds: ['t1', 't2'] }),
    },
    github: {
      pullRequests: {},
      createIssue: () => okAsync({ number: 12 }),
    },
    launch: async ({ userId }: { userId: string }) => {
      calls.push(['launch', userId]);
      return ok({ thread: { id: 't' }, threadId: 't', runnerId: 'r' });
    },
    followUp: async (userId: string, threadId: string, _content: string, branch?: string) => {
      calls.push(['followUp', userId, threadId, branch]);
      return ok(undefined);
    },
    proof: (userId: string) => ({
      startProof: async () => {
        calls.push(['proof', userId]);
        return ok({ proofId: 'p' });
      },
      pollProof: async () => ok({ status: 'running' }),
    }),
    steps: (userId: string) => {
      calls.push(['steps', userId]);
      return { startStep: async () => ok({}), pollStep: async () => ok({}) };
    },
    stopThreads: async (userId: string, threadIds: string[]) => {
      calls.push(['stopThreads', userId, threadIds]);
    },
    cleanupUnchanged: async (userId: string, threadIds: string[]) => {
      calls.push(['cleanupUnchanged', userId, threadIds]);
      return [];
    },
    cleanupRoleThread: async (userId: string, threadId: string) => {
      calls.push(['cleanupRoleThread', userId, threadId]);
    },
    ...over,
  } as never;
  return { deps, calls };
}

function build(deps: FactoryFlowRunsDeps, factory: Record<string, unknown> = {}) {
  const run: FactoryRunView = {
    id: 'r1',
    issueNumber: 7,
    threadIds: [],
    prUrl: null,
    reviews: [],
    stepOptions: [],
    roleThreads: [],
    stackedOn: null,
    launchStartedAt: null,
    startedAt: '2026-11-30T00:00:00.000Z',
  } as never;
  const ctx: FlowRunsContext = {
    deps,
    updateInFlight: async () => ok(true),
    earlyOf: new Map(),
    mergeOrder: new Map(),
    gate: {},
    waitThread: async () => ({ status: 'completed' }),
    waitRoleThread: async () => ({ status: 'completed' }),
  } as never;
  const attempt: RunAttempt = {
    job: {
      factory: { id: 'f1', userId: 'alice', projectId: 'p1', label: 'factory', ...factory },
      repo: 'o/r',
      mode: 'worktree',
      issue: { number: 7, title: 'Fix it', labels: ['bug'] },
      run,
    },
    scope,
    controller: new AbortController(),
    flow: { workflow: { nodes: [] } },
    projectDefaults: undefined,
    stepOptions: [],
    roleThreads: [],
    record: async () => {},
    legacyReplay: false,
  } as never;
  return buildStepCapabilities(ctx, attempt);
}

describe('step capabilities built for a flow attempt', () => {
  test("every runner call is made for the run's enabler", async () => {
    const { deps, calls } = hostWith();
    const { threads } = build(deps);
    await threads.launch({} as never);
    await threads.continuation!.followUp('t1', 'go on');
    await threads.continuation!.followUpOffBranch!('t9', 'answer again');
    await threads.proof!.startProof('t1', {} as never);
    expect(threads.steps).not.toBeNull();
    await threads.abandon('t3');
    await threads.removeUnchanged();
    await threads.role('review').release('t4');
    expect(calls).toEqual([
      ['steps', 'alice'],
      ['launch', 'alice'],
      // The run's branch guards a follow-up on its own thread; a reviewer's is on its own branch.
      ['followUp', 'alice', 't1', 'factory/issue-7-r1'],
      ['followUp', 'alice', 't9', undefined],
      ['proof', 'alice'],
      ['stopThreads', 'alice', ['t3']],
      ['cleanupUnchanged', 'alice', ['t1', 't2']],
      ['cleanupRoleThread', 'alice', 't4'],
    ]);
  });

  test('a feature the host lacks is null', () => {
    const { deps } = hostWith({
      followUp: undefined,
      proof: undefined,
      steps: undefined,
    } as never);
    const caps = build(deps);
    expect(caps.threads.continuation).toBeNull();
    expect(caps.threads.proof).toBeNull();
    expect(caps.threads.steps).toBeNull();
    // No per-enabler integration on this GitHub side: every merge takes the serial path.
    expect(caps.coordination.queue).toBeNull();
    expect(caps.issue.close).toBeNull();
  });

  test('the merge queue is there when GitHub builds per-enabler integration', () => {
    const { deps } = hostWith({
      github: { pullRequests: { integrationFor: () => ({}) } },
    } as never);
    expect(build(deps).coordination.queue).not.toBeNull();
  });

  test("a split is opened only with the factory's split setting", () => {
    const { deps } = hostWith();
    expect(build(deps, { tooBig: 'ask' }).issue.split).toBeNull();
    expect(build(deps, { tooBig: 'split' }).issue.split).not.toBeNull();
  });

  test("the issue's labels and the size gate come from the run's factory", () => {
    const { deps } = hostWith();
    const on = build(deps, { sizeGateEnabled: true, maxLowRiskLines: 120 });
    expect(on.issue.labels).toEqual(['bug']);
    expect(on.gates.policy.maxLowRiskLines).toBe(120);
    expect(
      build(deps, { sizeGateEnabled: false, maxLowRiskLines: 120 }).gates.policy,
    ).toMatchObject({ maxLowRiskLines: null });
  });

  // Issue #787: `create_pr` adds the closing line the agent left out.
  test("the pull request's body is read and written for the run's enabler", async () => {
    const calls: unknown[] = [];
    const { deps } = hostWith({
      github: {
        pullRequests: {
          body: {
            read: (pr: unknown) => {
              calls.push(['read', pr]);
              return okAsync('Fixed it.');
            },
            write: (pr: unknown, body: string) => {
              calls.push(['write', pr, body]);
              return okAsync(undefined);
            },
          },
        },
      },
    } as never);
    const { pullRequest } = build(deps);
    // No pull request yet: nothing to read or write.
    expect((await pullRequest.body?.read())?.isErr()).toBe(true);
    pullRequest.found('https://github.com/o/r/pull/9');
    expect((await pullRequest.body?.read())?.unwrapOr('')).toBe('Fixed it.');
    expect((await pullRequest.body?.write('Fixed it.\n\nCloses #7'))?.isOk()).toBe(true);
    const pr = { repo: 'o/r', number: 9, userId: 'alice', projectId: 'p1' };
    expect(calls).toMatchObject([
      ['read', pr],
      ['write', pr, 'Fixed it.\n\nCloses #7'],
    ]);
    expect(build(hostWith().deps).pullRequest.body).toBeNull();
  });
});

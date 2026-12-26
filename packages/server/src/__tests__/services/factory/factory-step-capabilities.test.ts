/**
 * The step capabilities of a test host (openspec factory-step-capabilities,
 * `testing.ts`): a feature the host leaves out is `null` exactly where the
 * step tells "absent" from a value, and the other members take the fallback
 * the step used before.
 */
import { describe, expect, test } from 'bun:test';

import { DEFAULT_MAX_LOW_RISK_LINES } from '@funny/shared/contracts/factory';
import { ok, okAsync } from 'neverthrow';

import {
  capabilitiesOfTestHost,
  type StepTestHost,
} from '../../../services/factory/engine/factory-step-capabilities/testing.js';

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

/** A host with only its required members. */
function bareDeps(): StepTestHost {
  return {
    scope,
    threadIds: [],
    prUrl: null,
    launchStartedAt: null,
    findLaunched: async () => null,
    launch: async () => ok({ thread: { id: 't' }, threadId: 't', runnerId: 'r' }) as never,
    waitThread: async () => ({ status: 'completed' as const, output: 'done' }),
    github: {
      branchAhead: () => okAsync(true),
      commentOnIssue: () => okAsync(undefined),
      findPullRequest: () => okAsync(null),
      pullRequests: {} as never,
    },
    record: async () => undefined,
    signal: new AbortController().signal,
  };
}

describe('step capabilities of a test host', () => {
  test('a feature the bag leaves out is null', () => {
    const caps = capabilitiesOfTestHost(bareDeps());
    expect(caps.coordination.queue).toBeNull();
    expect(caps.threads.continuation).toBeNull();
    expect(caps.issue.split).toBeNull();
    expect(caps.threads.proof).toBeNull();
    expect(caps.threads.steps).toBeNull();
    expect(caps.issue.close).toBeNull();
    expect(caps.coordination.paths.busy).toBeNull();
    expect(caps.coordination.paths.hold).toBeNull();
    expect(caps.threads.lastError).toBeNull();
    expect(caps.pullRequest.retarget).toBeNull();
    expect(caps.pullRequest.body).toBeNull();
    expect(caps.pullRequest.defaultBranch).toBeNull();
    expect(caps.coordination.stacking.blockerState).toBeNull();
  });

  test('a feature the bag has is not null', () => {
    const deps: StepTestHost = {
      ...bareDeps(),
      queue: {} as never,
      continuation: {} as never,
      split: { openIssue: async () => ok(1), queue: async () => {}, release: async () => {} },
      proof: {} as never,
      steps: {} as never,
      busyPaths: async () => [],
      holdForPaths: async () => true,
      lastAgentError: async () => null,
      retarget: async () => ok(undefined),
      defaultBranch: () => okAsync('main'),
      blockerState: async () => 'merged',
      github: {
        ...bareDeps().github,
        closeIssue: () => okAsync(undefined),
        pullRequests: { body: {} } as never,
      },
    };
    const caps = capabilitiesOfTestHost(deps);
    expect(caps.coordination.queue).not.toBeNull();
    expect(caps.threads.continuation).not.toBeNull();
    expect(caps.issue.split).not.toBeNull();
    expect(caps.threads.proof).not.toBeNull();
    expect(caps.threads.steps).not.toBeNull();
    expect(caps.issue.close).not.toBeNull();
    expect(caps.coordination.paths.busy).not.toBeNull();
    expect(caps.coordination.paths.hold).not.toBeNull();
    expect(caps.threads.lastError).not.toBeNull();
    expect(caps.pullRequest.retarget).not.toBeNull();
    expect(caps.pullRequest.body).not.toBeNull();
    expect(caps.pullRequest.defaultBranch).not.toBeNull();
    expect(caps.coordination.stacking.blockerState).not.toBeNull();
  });

  test('the other members take the fallback of their call site', async () => {
    const written: unknown[] = [];
    const deps = { ...bareDeps(), record: async (input: unknown) => void written.push(input) };
    const caps = capabilitiesOfTestHost(deps);
    expect(caps.record.legacyReplay).toBe(true);
    expect(await caps.record.approval.approved('sha')).toBe(false);
    expect(await caps.record.approval.current()).toBeNull();
    expect(await caps.record.approval.carry('a', 'b')).toBe(false);
    expect(await caps.threads.lastMessage('t')).toBeNull();
    expect(await caps.threads.removeUnchanged()).toEqual([]);
    expect(await caps.threads.agentOptions.overrides()).toEqual({});
    expect(caps.gates.policy).toEqual({
      sensitivePaths: [],
      maxLowRiskLines: DEFAULT_MAX_LOW_RISK_LINES,
      sizeIgnoredPaths: [],
      autoMerge: 'low_risk',
      approvalAdjustMaxLines: 0,
    });
    expect(await caps.gates.lintCleanup()).toBe(false);
    expect(await caps.coordination.paths.mergedSince('2026-11-30T00:00:00Z')).toEqual([]);
    expect(await caps.coordination.paths.exclusive(async () => 42)).toBe(42);
    expect(await caps.coordination.otherPullRequests()).toEqual([]);
    expect(typeof (await caps.coordination.reviewSlot('h', deps.signal))).toBe('function');
    // Without `enterStage` (tests), the stage is written as progress.
    await caps.record.enterStage('review');
    await caps.record.enterStage('merge');
    expect(written).toEqual([{ state: 'reviewing' }, { state: 'merging' }]);
  });

  test('a size limit the factory turned off stays off', () => {
    const caps = capabilitiesOfTestHost({ ...bareDeps(), maxLowRiskLines: null });
    expect(caps.gates.policy.maxLowRiskLines).toBeNull();
  });

  test('the pull request is the one an earlier attempt found, then the one this attempt finds', () => {
    const resumed = capabilitiesOfTestHost({
      ...bareDeps(),
      prUrl: 'https://github.com/o/r/pull/11',
    });
    expect(resumed.pullRequest.ref()?.number).toBe(11);
    const caps = capabilitiesOfTestHost(bareDeps());
    expect(caps.pullRequest.ref()).toBeNull();
    caps.pullRequest.found('https://github.com/o/r/pull/12');
    expect(caps.pullRequest.url()).toBe('https://github.com/o/r/pull/12');
    expect(caps.pullRequest.ref()).toEqual({
      repo: 'o/r',
      number: 12,
      branch: 'factory/issue-7-r1',
      userId: 'alice',
      projectId: 'p1',
    });
  });

  test('each role has one runner', () => {
    const caps = capabilitiesOfTestHost(bareDeps());
    expect(caps.threads.role('triage')).toBe(caps.threads.role('triage'));
    expect(caps.threads.role('review')).not.toBe(caps.threads.role('triage'));
  });
});

/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: application
 *
 * Step 1 of openspec factory-step-capabilities (design D6): the step
 * capabilities built from today's `FactoryActionProviderDeps`, so a step
 * module can take capabilities while the provider's entry and its tests stay
 * as they are. Deleted in step 2, when the flow runs build the capabilities.
 *
 * Every optional bag member becomes a required one. Where its call site
 * tells "absent" from a value, the capability keeps `null`; otherwise it
 * takes the fallback written at that call site, named next to the member.
 */

import { DEFAULT_MAX_LOW_RISK_LINES } from '@funny/shared/contracts/factory';
import { err, ok } from 'neverthrow';

import { prNumberOf } from '../../github/index.js';
import { createRoleRunner, type RoleRunner, type RoleThreads } from '../../role-runner/index.js';
import type { FactoryRunStage } from '../../runs/index.js';
import { runReaderOf, type FactoryActionProviderDeps } from '../factory-action-provider/shared.js';
import { roleThreadWait } from '../factory-thread-waits.js';
import type { StepCapabilities, StepRole } from './index.js';

/**
 * The bag's function as it is, or one that answers `fallback`. Either way a
 * caller awaits it in as many turns as `(await deps.x?.()) ?? fallback` took,
 * so what runs concurrently (an early review) starts when it did.
 */
function orElse<A extends unknown[], R>(
  fn: ((...args: A) => Promise<R> | PromiseLike<R>) | undefined,
  fallback: R,
): (...args: A) => Promise<R> {
  return fn ? (...args) => Promise.resolve(fn(...args)) : () => Promise.resolve(fallback);
}

/** The step capabilities of a run, from the provider's dependency bag. */
export function capabilitiesFromDeps(deps: FactoryActionProviderDeps): StepCapabilities {
  const { scope } = deps;
  /** The run's pull request: found by an earlier attempt, or by this one's `create_pr`. */
  let prUrl = deps.prUrl;
  const reader = runReaderOf(scope);
  const issueNumber = scope.issueNumber;
  /** The role threads of `roles.ts` before step 1: one runner per role. */
  const runners = new Map<StepRole, RoleRunner>();
  const roleRunner = (role: StepRole): RoleRunner => {
    const known = runners.get(role);
    if (known) return known;
    const offBranch = deps.continuation?.followUpOffBranch;
    const followUp =
      offBranch && deps.continuation
        ? { send: offBranch, completedAt: deps.continuation.completedAt }
        : undefined;
    const find = role === 'triage' ? deps.findTriageThread : deps.findReviewThread;
    const threads: RoleThreads = {
      launch: deps.launch,
      find: async (prefix, since) => (await find?.(prefix, since)) ?? null,
      // A role's answer left in a turn that never ended is taken, and its thread stopped.
      wait: roleThreadWait(deps.waitRoleThread ?? deps.waitThread, deps.abandon, scope),
      finalMessage: async (threadId) => (await deps.lastThreadMessage?.(threadId)) ?? null,
      followUp,
      abandon: deps.abandon,
      release: deps.releaseRoleWorkspace,
      noted: async (threadId) => deps.recordRoleThread?.(role, threadId),
    };
    const runner = createRoleRunner(threads, { runId: scope.runId });
    runners.set(role, runner);
    return runner;
  };

  return {
    record: {
      scope,
      stored: {
        threadIds: deps.threadIds,
        prUrl: deps.prUrl,
        metrics: deps.metrics ?? null,
        reviews: deps.reviews ?? [],
        regressionProof: deps.storedProof ?? null,
        triage: deps.triage ?? null,
        admittedAt: deps.admittedAt ?? null,
        launchStartedAt: deps.launchStartedAt,
        specValidation: deps.specValidation ?? [],
      },
      // `deps.legacyReplay ?? true` in `threads.ts`.
      legacyReplay: deps.legacyReplay ?? true,
      write: (input) => deps.record(input),
      // Absent (tests): the state is written like any other progress.
      enterStage: async (stage: FactoryRunStage) =>
        deps.enterStage
          ? deps.enterStage(stage)
          : deps.record({ state: stage === 'review' ? 'reviewing' : 'merging' }),
      noteStepOptions: orElse(deps.recordStepOptions, undefined),
      noteRoleThread: orElse(deps.recordRoleThread, undefined),
      approval: {
        approved: orElse(deps.mergeApproved, false),
        current: orElse(deps.mergeApproval, null),
        carry: orElse(deps.carryMergeApproval, false),
        noteGap: orElse(deps.noteApprovalGap, undefined),
        moved: orElse(deps.onApprovalMoved, undefined),
      },
    },
    threads: {
      launch: (body) => deps.launch(body),
      find: (titlePrefix, since) => deps.findLaunched(titlePrefix, since),
      abandon: orElse(deps.abandon, undefined),
      wait: (threadId, signal, after) => deps.waitThread(threadId, signal, after),
      continuation: deps.continuation ?? null,
      lastMessage: orElse(deps.lastThreadMessage, null),
      // `threads.ts` skips reading the agent's error without it.
      lastError: deps.lastAgentError ?? null,
      agentOptions: {
        overrides: orElse(deps.stepOverrides, {}),
        project: deps.projectDefaults ?? null,
      },
      removeUnchanged: orElse(deps.removeUnchangedWorktrees, []),
      role: roleRunner,
      steps: deps.steps ?? null,
      proof: deps.proof ?? null,
    },
    issue: {
      labels: deps.issueLabels ?? [],
      text: orElse(deps.issueText, null),
      updatedAt: orElse(deps.issueUpdatedAt, null),
      comment: async (body) => {
        if (issueNumber === null) return err('the run has no issue');
        const posted = await deps.github.commentOnIssue(reader, issueNumber, body);
        return posted.isOk() ? ok(undefined) : err(posted.error.message);
      },
      close: deps.github.closeIssue
        ? async (reason) => {
            if (issueNumber === null) return err('the run has no issue');
            const closed = await deps.github.closeIssue!(reader, issueNumber, reason);
            return closed.isOk() ? ok(undefined) : err(closed.error.message);
          }
        : null,
      release: orElse(deps.releaseIssue, undefined),
      dropLabel: orElse(deps.dropLabel, undefined),
      split: deps.split ?? null,
    },
    pullRequest: {
      ref: () => {
        const number = prNumberOf(prUrl);
        if (number === null) return null;
        return {
          repo: scope.repo,
          number,
          branch: scope.branch,
          userId: scope.userId,
          projectId: scope.projectId,
        };
      },
      url: () => prUrl,
      found: (url) => {
        prUrl = url;
      },
      comment: async (body) => {
        const number = prNumberOf(prUrl);
        if (number === null) return err('the run has no pull request');
        const commented = await deps.github.commentOnIssue(reader, number, body);
        return commented.isOk() ? ok(undefined) : err(commented.error.message);
      },
      port: deps.github.pullRequests,
      find: () => deps.github.findPullRequest(reader, scope.branch),
      branchAhead: () =>
        deps.github.branchAhead(reader, scope.branch, deps.startBranch ?? undefined),
      retarget: deps.retarget ?? null,
      defaultBranch: deps.defaultBranch ?? null,
      startBranch: deps.startBranch ?? null,
    },
    gates: {
      policy: {
        // `classifyRisk` adds none without them, and counts the default limit.
        sensitivePaths: deps.sensitivePaths ?? [],
        maxLowRiskLines:
          deps.maxLowRiskLines === undefined ? DEFAULT_MAX_LOW_RISK_LINES : deps.maxLowRiskLines,
        sizeIgnoredPaths: deps.sizeIgnoredPaths ?? [],
        // Only `all` is read; anything else merges low-risk changes only.
        autoMerge: deps.autoMerge ?? 'low_risk',
        approvalAdjustMaxLines: deps.approvalAdjustMaxLines ?? 0,
      },
      lintCleanup: orElse(deps.lintCleanup, false),
    },
    coordination: {
      paths: {
        // Triage checks no paths without both.
        busy: deps.busyPaths ? () => deps.busyPaths!() : null,
        mergedSince: orElse(deps.mergedPathsSince, []),
        hold: deps.holdForPaths ? (blockers, triage) => deps.holdForPaths!(blockers, triage) : null,
        // `factory-triage.ts`: without it the work runs directly.
        exclusive: (work) => (deps.exclusive ? deps.exclusive(work) : work()),
      },
      otherPullRequests: orElse(deps.otherPullRequests, []),
      // The reviewer takes no slot without it.
      reviewSlot: orElse(deps.reviewSlot, () => {}),
      queue: deps.queue ?? null,
      stacking: {
        stackedOn: deps.stackedOn ?? null,
        blockerState: deps.blockerState ?? null,
      },
      registerEarly: (early) => deps.registerEarly?.(early),
      onChangeSize: (lines) => deps.onChangeSize?.(lines),
      spec: {
        enabled: deps.specStage ?? false,
        start: orElse(deps.startSpec, undefined),
      },
    },
  };
}

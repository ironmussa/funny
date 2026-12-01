/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: application
 *
 * The read-only roles of a factory run, triage and review, built on the
 * run's deps with the provider's own checks and publishing.
 */

import { contractOf, type FactoryReviewVerdict } from '@funny/shared/contracts/factory';
import { err, ok } from 'neverthrow';

import { createRoleRunner, type RoleThreads } from '../../role-runner/index.js';
import {
  createFactoryReviewer,
  createFactoryTriage,
  type FactoryReviewerDeps,
} from '../../roles/index.js';
import type { FactoryRunStage } from '../../runs/index.js';
import { roleThreadWait } from '../factory-thread-waits.js';
import type { ActionCore } from './core.js';
import { reviewCounted, type ClassifiedHead, type IssueRunScope } from './shared.js';
import type { WorktreeBase } from './threads.js';

/** What the roles read of the rest of the provider. */
interface RoleLinks {
  worktreeBase(): Promise<WorktreeBase>;
  classifyHead(): Promise<ClassifiedHead | null>;
  publishVerdict(verdict: FactoryReviewVerdict): Promise<{ comment: boolean; status: boolean }>;
  publishCarriedStatus(verdict: FactoryReviewVerdict): Promise<boolean>;
  enterStage(stage: FactoryRunStage): Promise<void>;
  integrationOf: NonNullable<FactoryReviewerDeps['integrationOf']>;
  diffBase(): string | null;
}

/** The run's triager and reviewer. */
export function createRunRoles(core: ActionCore, links: RoleLinks) {
  const { deps, scope, state, count, pullRequest, reader } = core;
  const { worktreeBase, classifyHead, publishVerdict, publishCarriedStatus, enterStage } = links;
  const offBranch = deps.continuation?.followUpOffBranch;
  const askAgain =
    offBranch && deps.continuation
      ? { send: offBranch, completedAt: deps.continuation.completedAt }
      : undefined;

  // Triage and review judge a change against the run's issue. A run without
  // one never reaches them: its flow is refused when it has such a step
  // (`validateFlowForSubject`), and the step entries below refuse again. The
  // roles are still built, on a scope whose issue number is never used.
  const roleScope: IssueRunScope = { ...scope, issueNumber: scope.issueNumber ?? 0 };
  // A role's answer left in a turn that never ended is taken, and its thread stopped.
  const waitRole = roleThreadWait(deps.waitRoleThread ?? deps.waitThread, deps.abandon, scope);

  /**
   * The run's role threads (`role-runner`'s runner adapter): launched as the
   * enabler, adopted by title since the run's admission, noted on the run
   * under `role`, their checkout freed once their answer is stored.
   */
  const roleThreads = (
    role: 'triage' | 'review',
    find: ((titlePrefix: string, since: string) => Promise<string | null>) | undefined,
  ): RoleThreads => ({
    launch: deps.launch,
    find: async (prefix, since) => (await find?.(prefix, since)) ?? null,
    wait: waitRole,
    finalMessage: async (threadId) => (await deps.lastThreadMessage?.(threadId)) ?? null,
    followUp: askAgain,
    abandon: deps.abandon,
    release: deps.releaseRoleWorkspace,
    noted: async (threadId) => deps.recordRoleThread?.(role, threadId),
  });
  const runnerFor = (role: 'triage' | 'review', find: Parameters<typeof roleThreads>[1]) =>
    createRoleRunner(roleThreads(role, find), { runId: scope.runId });

  const triager = createFactoryTriage({
    scope: roleScope,
    issueUrl: scope.issueUrl ?? null,
    stored: deps.triage ?? null,
    specStage: deps.specStage ?? false,
    startSpec: deps.startSpec,
    since: deps.admittedAt ?? new Date(0).toISOString(),
    signal: deps.signal,
    roles: runnerFor('triage', deps.findTriageThread),
    worktreeBase,
    comment: async (body) => {
      const posted = await deps.github.commentOnIssue(reader, roleScope.issueNumber, body);
      return posted.isOk() ? ok(undefined) : err(posted.error.message);
    },
    closeIssue: deps.github.closeIssue
      ? async (reason) => {
          const closed = await deps.github.closeIssue!(reader, roleScope.issueNumber, reason);
          return closed.isOk() ? ok(undefined) : err(closed.error.message);
        }
      : undefined,
    // A run with a pull request has no implementer to start: it waits for no
    // paths, or the runs started after it would merge first (openspec
    // factory-merge-fewer-bounces, D5).
    busyPaths: deps.busyPaths && (async () => (pullRequest() ? [] : deps.busyPaths!())),
    issueUpdatedAt: deps.issueUpdatedAt,
    issueText: deps.issueText,
    hold: deps.holdForPaths,
    mergedPathsSince: deps.mergedPathsSince,
    split: deps.split,
    dropLabel: deps.dropLabel,
    exclusive: deps.exclusive,
    record: deps.record,
    count: (event) => count(state.metrics, { event }),
  });

  const reviewer = createFactoryReviewer({
    scope: roleScope,
    issueUrl: scope.issueUrl ?? null,
    issueText: deps.issueText,
    reviews: deps.reviews ?? [],
    since: deps.admittedAt ?? new Date(0).toISOString(),
    signal: deps.signal,
    pullRequest,
    prUrl: () => state.prUrl,
    headSha: async () => {
      const pr = pullRequest();
      if (!pr) return err('The run has no pull request yet.');
      const head = await deps.github.pullRequests.pullHead(pr);
      return head.isOk() ? ok(head.value.sha) : err(head.error.message);
    },
    classify: classifyHead,
    roles: runnerFor('review', deps.findReviewThread),
    contract: () => contractOf({ triage: triager.current() }),
    validation: () => deps.specValidation ?? [],
    worktreeBase,
    otherPullRequests: deps.otherPullRequests,
    acquireSlot: deps.reviewSlot,
    publish: publishVerdict,
    publishStatus: publishCarriedStatus,
    record: deps.record,
    enterReview: () => enterStage('review'),
    count: (event) => count(reviewCounted(state.metrics, event), { event }),
    integrationOf: (sha) => links.integrationOf(sha),
    diffBase: () => links.diffBase(),
  });

  return { triager, reviewer };
}

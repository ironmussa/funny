/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: application
 *
 * The read-only roles of a factory run, triage and review, built on the
 * run's step capabilities with the provider's own checks and publishing.
 */

import { contractOf, type FactoryReviewVerdict } from '@funny/shared/contracts/factory';
import { err, ok } from 'neverthrow';

import {
  createFactoryReviewer,
  createFactoryTriage,
  type FactoryReviewerDeps,
} from '../../roles/index.js';
import type { StepCapabilities } from '../factory-step-capabilities/index.js';
import type { ActionCore } from './core.js';
import { reviewCounted, type ClassifiedHead, type IssueRunScope } from './shared.js';
import type { WorktreeBase } from './threads.js';

/** The capabilities triage and review take (openspec factory-step-capabilities, D3). */
export type RoleCapabilities = Pick<
  StepCapabilities,
  'record' | 'threads' | 'issue' | 'pullRequest' | 'coordination'
>;

/** What the roles read of the rest of the provider. */
interface RoleLinks {
  worktreeBase(): Promise<WorktreeBase>;
  classifyHead(): Promise<ClassifiedHead | null>;
  publishVerdict(verdict: FactoryReviewVerdict): Promise<{ comment: boolean; status: boolean }>;
  publishCarriedStatus(verdict: FactoryReviewVerdict): Promise<boolean>;
  integrationOf: NonNullable<FactoryReviewerDeps['integrationOf']>;
  diffBase(): string | null;
}

/** The run's triager and reviewer. */
export function createRunRoles(core: ActionCore, caps: RoleCapabilities, links: RoleLinks) {
  const { scope, state, count } = core;
  const { record, threads, issue, pullRequest, coordination } = caps;
  const { worktreeBase, classifyHead, publishVerdict, publishCarriedStatus } = links;
  const { paths } = coordination;
  const busy = paths.busy;

  // Triage and review judge a change against the run's issue. A run without
  // one never reaches them: its flow is refused when it has such a step
  // (`validateFlowForSubject`), and the step entries below refuse again. The
  // roles are still built, on a scope whose issue number is never used.
  const roleScope: IssueRunScope = { ...scope, issueNumber: scope.issueNumber ?? 0 };
  const since = record.stored.admittedAt ?? new Date(0).toISOString();

  const triager = createFactoryTriage({
    scope: roleScope,
    issueUrl: scope.issueUrl ?? null,
    stored: record.stored.triage,
    specStage: coordination.spec.enabled,
    startSpec: () => coordination.spec.start(),
    since,
    signal: core.signal,
    roles: threads.role('triage'),
    worktreeBase,
    comment: (body) => issue.comment(body),
    closeIssue: issue.close ?? undefined,
    // A run with a pull request has no implementer to start: it waits for no
    // paths, or the runs started after it would merge first (openspec
    // factory-merge-fewer-bounces, D5).
    busyPaths: busy ? async () => (pullRequest.ref() ? [] : busy()) : undefined,
    issueUpdatedAt: () => issue.updatedAt(),
    issueText: () => issue.text(),
    hold: paths.hold ?? undefined,
    mergedPathsSince: (at) => paths.mergedSince(at),
    split: issue.split ?? undefined,
    dropLabel: () => issue.dropLabel(),
    exclusive: (work) => paths.exclusive(work),
    record: (input) => record.write(input),
    count: (event) => count(state.metrics, { event }),
  });

  const reviewer = createFactoryReviewer({
    scope: roleScope,
    issueUrl: scope.issueUrl ?? null,
    issueText: () => issue.text(),
    reviews: record.stored.reviews,
    since,
    signal: core.signal,
    pullRequest: () => pullRequest.ref(),
    prUrl: () => pullRequest.url(),
    headSha: async () => {
      const pr = pullRequest.ref();
      if (!pr) return err('The run has no pull request yet.');
      const head = await pullRequest.port.pullHead(pr);
      return head.isOk() ? ok(head.value.sha) : err(head.error.message);
    },
    classify: classifyHead,
    roles: threads.role('review'),
    contract: () => contractOf({ triage: triager.current() }),
    validation: () => record.stored.specValidation,
    worktreeBase,
    otherPullRequests: () => coordination.otherPullRequests(),
    acquireSlot: (holder, signal) => coordination.reviewSlot(holder, signal),
    publish: publishVerdict,
    publishStatus: publishCarriedStatus,
    record: (input) => record.write(input),
    enterReview: () => record.enterStage('review'),
    count: (event) => count(reviewCounted(state.metrics, event), { event }),
    integrationOf: (sha) => links.integrationOf(sha),
    diffBase: () => links.diffBase(),
  });

  return { triager, reviewer };
}

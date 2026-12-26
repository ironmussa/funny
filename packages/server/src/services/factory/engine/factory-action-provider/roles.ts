/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: application
 *
 * The read-only roles of a factory run, triage, its spec step and review,
 * built on the run's step capabilities with the provider's own checks and
 * publishing.
 */

import {
  contractOf,
  type FactoryOwnStage,
  type FactoryReviewVerdict,
} from '@funny/shared/contracts/factory';
import { err, ok, type Result } from 'neverthrow';

import { resolveStageAgent, type AgentChoiceLevel, type ResolvedAgent } from '../../flow/index.js';
import {
  createFactoryReviewer,
  createFactorySpecStep,
  createFactoryTriage,
  specMarkdown,
  type FactoryReviewerDeps,
} from '../../roles/index.js';
import type { StepCapabilities } from '../factory-step-capabilities/index.js';
import type { ActionCore } from './core.js';
import {
  reviewCounted,
  triageGateOutcome,
  type ClassifiedHead,
  type IssueRunScope,
} from './shared.js';
import type { WorktreeBase } from './threads.js';

/** The capabilities triage and review take (openspec factory-step-capabilities, D3). */
export type RoleCapabilities = Pick<
  StepCapabilities,
  'record' | 'threads' | 'issue' | 'pullRequest' | 'coordination' | 'gates'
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

/** The run's triager, spec step and reviewer. */
export function createRunRoles(core: ActionCore, caps: RoleCapabilities, links: RoleLinks) {
  const { scope, state, count } = core;
  const { record, threads, issue, pullRequest, coordination, gates } = caps;
  const { worktreeBase, classifyHead, publishVerdict, publishCarriedStatus } = links;
  const { paths } = coordination;
  const busy = paths.busy;

  // Triage and review judge a change against the run's issue. A run without
  // one never reaches them: its flow is refused when it has such a step
  // (`validateFlowForSubject`), and the step entries below refuse again. The
  // roles are still built, on a scope whose issue number is never used.
  const roleScope: IssueRunScope = { ...scope, issueNumber: scope.issueNumber ?? 0 };

  /**
   * A role's agent (openspec factory-stage-agents): the factory's choice for
   * the stage now, the flow step's own options, then the project's defaults.
   * An error (a read-only role on a provider that cannot run read-only) starts nothing.
   */
  const stageAgent = async (
    stage: FactoryOwnStage,
    flow: AgentChoiceLevel,
  ): Promise<Result<ResolvedAgent, string>> =>
    resolveStageAgent(stage, {
      stageAgents: await threads.agentOptions.stageAgents(),
      flow,
      project: threads.agentOptions.project,
    })
      .map(({ provider, model, effort }) => ({ provider, model, effort }))
      .mapErr((problem) => problem.message);
  const since = record.stored.admittedAt ?? new Date(0).toISOString();

  const triager = createFactoryTriage({
    scope: roleScope,
    issueUrl: scope.issueUrl ?? null,
    stored: record.stored.triage,
    specStep: coordination.spec.enabled,
    changeKinds: core.flow.changeKinds,
    changeKind: () => gates.changeKind(),
    since,
    signal: core.signal,
    roles: threads.role('triage'),
    agent: (opts) => stageAgent('triage', opts),
    worktreeBase,
    comment: (body) => issue.comment(body),
    closeIssue: issue.close ?? undefined,
    // A run with a pull request has no implementer to start: it waits for no
    // paths, or the runs started after it would merge first (openspec
    // factory-merge-fewer-bounces, D5).
    busyPaths: busy ? async () => (pullRequest.ref() ? [] : busy()) : undefined,
    overlapIgnoredPaths: paths.ignored,
    issueUpdatedAt: () => issue.updatedAt(),
    issueText: () => issue.text(),
    lastTurn: (threadId) => threads.lastTurn(threadId),
    hold: paths.hold ?? undefined,
    mergedPathsSince: (at) => paths.mergedSince(at),
    split: issue.split ?? undefined,
    dropLabel: () => issue.dropLabel(),
    exclusive: (work) => paths.exclusive(work),
    record: (input) => record.write(input),
    count: (event) => count(state.metrics, { event }),
    noteDecision: async (triage) => {
      const outcome = triageGateOutcome(triage.decision);
      if (!outcome) return;
      await record.gates.decided({
        gate: 'triage',
        outcome,
        reason: outcome === 'pass' ? null : triage.decision,
        threadId: triage.threadId ?? null,
      });
    },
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
    agent: (opts) => stageAgent('review', opts),
    contract: () => contractOf({ triage: triager.current() }),
    // What the proof ran as, not what was claimed: the reviewer covers what it did not show.
    proved: (sha) => {
      const proof = state.lastProof?.record ?? record.stored.regressionProof;
      return { kind: proof?.kind ?? 'behavior', ofThisCommit: proof?.headSha === sha };
    },
    validation: () => record.stored.specValidation,
    spec: () => {
      const approved = record.stored.approvedSpec;
      return approved ? specMarkdown(approved, '# Approved spec') : null;
    },
    worktreeBase,
    otherPullRequests: () => coordination.otherPullRequests(),
    acquireSlot: (holder, signal) => coordination.reviewSlot(holder, signal),
    publish: publishVerdict,
    publishStatus: publishCarriedStatus,
    record: (input) => record.write(input),
    enterReview: () => record.enterStage('review'),
    count: (event) => count(reviewCounted(state.metrics, event), { event }),
    noteVerdict: (verdict, passed) =>
      record.gates.decided({
        gate: 'review',
        headSha: verdict.sha,
        outcome: passed ? 'pass' : 'fail',
        reason: passed ? null : `${verdict.findings?.length ?? 0} findings`,
        threadId: verdict.threadId ?? null,
      }),
    integrationOf: (sha) => links.integrationOf(sha),
    diffBase: () => links.diffBase(),
  });

  const specStep = createFactorySpecStep({
    triage: () => triager.current(),
    // An approved spec is stored as triage's contract and as the reviewer's checklist.
    approved: () => triager.current()?.fromSpec === true || record.stored.specValidation.length > 0,
    agent: (opts) => stageAgent('spec', opts),
    park: () => record.write({ state: 'needs_spec', failureReason: null }),
    start: (agent) => coordination.spec.start(agent),
  });

  return { triager, specStep, reviewer };
}

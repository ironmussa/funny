/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: application
 *
 * A member's merge approval of a high-risk change, followed to the commits it
 * covers (openspec factory-approval-survives-integration), and the risk
 * reasons that hold a merge when it does not.
 */

import type { FactoryMergeApproval, FactoryRisk } from '@funny/shared/contracts/factory';

import { log } from '../../../../lib/logger.js';
import { changeDeltaOnRunner, type ChangeDelta } from '../../runner-jobs/index.js';
import {
  approvalCovers,
  approvalGapOf,
  approvalMoveComment,
  type ApprovalCoverage,
  type ApprovalMove,
} from '../factory-approval-carry.js';
import type { StepCapabilities } from '../factory-step-capabilities/index.js';
import type { ActionCore } from './core.js';
import type { ClassifiedHead } from './shared.js';

/** What the risk check reads of a head, brought up to it (`riskRecords`). */
export interface RiskRecords {
  risk: FactoryRisk | null;
  approvedSha: string | null;
  refusal: string;
}

/** What the approvals read of the rest of the provider. */
interface ApprovalLinks {
  classifyHead(): Promise<ClassifiedHead | null>;
}

/** Why a high-risk head is not merged by itself, and the approval moves that change it. */
/** The capabilities the approval moves take (openspec factory-step-capabilities, D3). */
export type ApprovalCapabilities = Pick<
  StepCapabilities,
  'record' | 'threads' | 'pullRequest' | 'gates'
>;

export function createApprovalMoves(
  core: ActionCore,
  caps: ApprovalCapabilities,
  links: ApprovalLinks,
) {
  const { scope, threadIds, state, count, signal } = core;
  const { approval: approvals } = caps.record;
  const { threads, pullRequest, gates } = caps;
  const { classifyHead } = links;
  /**
   * Carry a member's approval of `from` to the base merge `to`, and say so like
   * any other move (D6): the change is the same, but no person approved `to`.
   */
  async function carryApprovalAcrossBaseMerge(from: string, to: string): Promise<void> {
    if (!(await approvals.carry(from, to))) return;
    await count(state.metrics, { event: 'merge_approval_moved_same' });
    const approval = await approvals.current();
    if (approval?.sha !== to) return;
    await announceApprovalMove({
      userId: approval.userId,
      from: approval.carriedFrom ?? from,
      to,
      kind: 'same',
      lines: 0,
      files: [],
      baseFiles: [],
    });
  }

  /**
   * The risk records of `sha`, brought up to it: its class (classified now
   * when it was not), and a member's approval of another commit moved to it
   * when it covers it. `refusal` says why an approval of another commit does
   * not ('' when there is none to move).
   */
  async function riskRecords(sha: string): Promise<RiskRecords> {
    if (gates.policy.autoMerge === 'all') return { risk: null, approvedSha: null, refusal: '' };
    const change = await classifyHead();
    const risk = change?.sha === sha ? { ...change.risk, headSha: sha } : null;
    if (risk?.level !== 'high') return { risk, approvedSha: null, refusal: '' };
    if (await approvals.approved(sha)) return { risk, approvedSha: sha, refusal: '' };
    const refusal = await approvalNotMoved(sha, risk);
    return { risk, approvedSha: refusal === null ? sha : null, refusal: refusal ?? '' };
  }

  /** Why the approval of another commit does not cover a head, by `approved..head`: asked once. */
  const approvalRefusals = new Map<string, string>();

  /**
   * A member approved another commit of this pull request: move the approval
   * to `sha` when it covers it (openspec factory-approval-survives-integration,
   * D3). Null when `sha` is approved now; else why not ('' when there is no
   * approval to move). The delta is always taken from the commit the member
   * approved, so adjustments cannot add up.
   */
  async function approvalNotMoved(
    sha: string,
    risk: Pick<FactoryRisk, 'keys' | 'paths'>,
  ): Promise<string | null> {
    const approval = await approvals.current();
    if (!approval || approval.sha === sha) return '';
    const approved = approval.carriedFrom ?? approval.sha;
    const asked = `${approved}..${sha}`;
    const known = approvalRefusals.get(asked);
    if (known !== undefined) return known;
    const input = {
      delta: await changeSince(approved, sha),
      maxAdjustLines: gates.policy.approvalAdjustMaxLines,
      approvedRiskKeys: approval.riskKeys,
      riskKeys: risk.keys,
      approvedPaths: approval.paths,
      paths: risk.paths,
    };
    const coverage = approvalCovers(input);
    const reason = coverage.covers ? await moveApproval(approval, sha, coverage) : coverage.reason;
    if (reason !== null) approvalRefusals.set(asked, reason);
    // The member is asked again: keep what differs from the commit they read (D2).
    if (!coverage.covers) {
      await approvals.noteGap(
        approval.sha,
        approvalGapOf(input, sha, coverage.reason, new Date().toISOString()),
      );
    }
    return reason;
  }

  /**
   * Move `approval` to `sha`, which it covers. Null when `sha` is approved now;
   * the move is a compare-and-set, so a new approval written meanwhile wins.
   */
  async function moveApproval(
    approval: FactoryMergeApproval,
    sha: string,
    { kind, lines, files, baseFiles }: Extract<ApprovalCoverage, { covers: true }>,
  ): Promise<string | null> {
    await approvals.carry(approval.sha, sha, { kind, lines, files, baseFiles });
    await count(state.metrics, { event: `merge_approval_moved_${kind}` });
    if (!(await approvals.approved(sha))) return 'the approval changed meanwhile';
    const from = approval.carriedFrom ?? approval.sha;
    await announceApprovalMove({
      userId: approval.userId,
      from,
      to: sha,
      kind,
      lines,
      files,
      baseFiles,
    });
    return null;
  }

  /**
   * Say where the approval went (D6): a comment on the pull request and a row
   * in the approver's activities. The stored move is the record; a comment
   * that fails is logged and never stops the merge.
   */
  async function announceApprovalMove(move: ApprovalMove): Promise<void> {
    await approvals.moved(move);
    if (!pullRequest.ref()) return;
    const commented = await pullRequest.comment(approvalMoveComment(move));
    if (commented.isOk()) return;
    log.warn('Issue factory could not comment a moved merge approval on the pull request', {
      namespace: 'factory',
      runId: scope.runId,
      from: move.from,
      to: move.to,
      error: commented.error,
    });
  }

  /** How the pull request's change differs at `from` and at `to`, from the run's runner; null when it cannot say. */
  async function changeSince(from: string, to: string): Promise<ChangeDelta | null> {
    const pr = pullRequest.ref();
    const threadId = threadIds[0];
    const steps = threads.steps;
    if (!pr || !threadId || !steps) return null;
    const head = await pullRequest.port.pullHead(pr);
    if (head.isErr()) return null;
    const delta = await changeDeltaOnRunner(
      steps,
      threadId,
      { from, to, baseBranch: head.value.baseRef, branch: scope.branch },
      signal,
    );
    if (delta.isErr()) {
      log.warn('Issue factory could not compare a change with its approved commit', {
        namespace: 'factory',
        runId: scope.runId,
        from,
        to,
        error: delta.error,
      });
      return null;
    }
    return delta.value;
  }

  return { riskRecords, carryApprovalAcrossBaseMerge };
}

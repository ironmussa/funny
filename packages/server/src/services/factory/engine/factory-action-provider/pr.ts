/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: application
 *
 * `create_pr` of the factory's `ActionProvider`: the pull request the agent
 * opened from the run's branch, or the run's "no change" outcome.
 */

import { factoryBaseMissingText } from '@funny/shared/contracts/factory';
import type { ActionResult } from '@funny/workflows/compiler';
import type { Result } from 'neverthrow';

import { log } from '../../../../lib/logger.js';
import { withClosingReference } from '../../host/index.js';
import type { StepCapabilities } from '../factory-step-capabilities/index.js';
import type { ActionCore } from './core.js';
import { keptWorkReason, keptWorktreeLine, NO_CHANGE_LINE } from './shared.js';

/** The capabilities `create_pr` takes (openspec factory-step-capabilities, D3). */
export type PullRequestStepCapabilities = Pick<
  StepCapabilities,
  'record' | 'threads' | 'issue' | 'pullRequest'
>;

/** Where the run's pull request must merge. */
export interface PullRequestTarget {
  /** The run's base: its blocker's branch while stacked, else the branch the factory merges into. */
  base: () => PromiseLike<Result<string, { message: string }>> | undefined;
  /**
   * The run's base when GitHub says it no longer exists, read when `create_pr`
   * runs; null when it exists, could not be read, or the run is stacked on its
   * blocker's branch.
   */
  missingBase?: () => Promise<string | null>;
  /**
   * A stacked run whose blocker already merged leaves the blocker's branch,
   * which GitHub may have deleted, for the run's own base; `baseRef` is where
   * its pull request merges now. `not-stacked`: there is none to leave.
   */
  leaveLandedBlocker?: (
    baseRef: string,
  ) => Promise<'retargeted' | 'not-stacked' | { error: string }>;
}

/** `create_pr`: find the agent's pull request, or end the run with no change. */
export function createPullRequestStep(
  core: ActionCore,
  caps: PullRequestStepCapabilities,
  target?: PullRequestTarget,
) {
  const { scope, threadIds, state, count } = core;
  const { record, threads, issue, pullRequest } = caps;
  /** Say the no-change outcome on the issue; a comment that fails is logged, not fatal. */
  async function commentNoChange(issueNumber: number, body: string): Promise<void> {
    const commented = await issue.comment(body);
    if (commented.isOk()) return;
    log.warn('Issue factory could not comment a no-change outcome on the issue', {
      namespace: 'factory',
      runId: scope.runId,
      issue: issueNumber,
      error: commented.error,
    });
  }

  /**
   * The agent pushed no commit and opened no pull request: say so on the issue
   * with its explanation and remove the run's checkout. Not ok, so the flow
   * stops here.
   *
   * With nothing left behind, the agent decided there is nothing to change: the
   * run ends as `no_change` (not a failure) and the issue goes back to a person
   * for triage. The issue is not closed: "nothing to change" is the agent's
   * opinion (an index issue is not done; a bug may not really be fixed).
   *
   * A checkout with uncommitted files or unpushed commits is kept and named in
   * the comment, and the run waits for a person (`waiting_human`, reason `no
   * change`, or `not pushed` when it holds commits): the agent may have stopped
   * before committing (issue #229 lost 85 edited files this way) or before
   * pushing (#542).
   */
  async function noChange(): Promise<ActionResult> {
    const threadId = threadIds[0];
    const explanation = threadId ? await threads.lastMessage(threadId) : null;
    const kept = await threads.removeUnchanged();
    const body = [NO_CHANGE_LINE, explanation, ...kept.map(keptWorktreeLine)]
      .filter(Boolean)
      .join('\n\n');
    // A run without an issue has none to comment on or hand back: with nothing kept, it is done.
    if (scope.issueNumber !== null) await commentNoChange(scope.issueNumber, body);
    if (kept.length > 0) {
      await record.write({ state: 'waiting_human', failureReason: keptWorkReason(kept) });
    } else {
      await issue.release();
      // The step stays recorded: the run's step chain shows how far it went.
      await record.write({
        state: scope.issueNumber === null ? 'done' : 'no_change',
        failureReason: null,
      });
    }
    await count(state.metrics, { event: 'no_change' });
    return {
      ok: false,
      error: `No change: the agent made no commit on ${scope.branch} and opened no pull request.`,
      metadata: { outcome: 'no_change' },
    };
  }

  /**
   * The agent may open its pull request against another branch than the run's
   * base (the repository's default instead of the factory's configured one):
   * point it at the base, so the factory never merges elsewhere. The reason
   * the run cannot go on, or null.
   */
  async function retargetIfMisdirected(baseRef: string | undefined): Promise<string | null> {
    if (!baseRef || !target) return null;
    const left = (await target.leaveLandedBlocker?.(baseRef)) ?? 'not-stacked';
    if (left === 'retargeted') return null;
    if (left !== 'not-stacked') return left.error;
    const base = await target.base();
    if (!base || base.isErr() || base.value === baseRef) return null;
    const retarget = pullRequest.retarget;
    if (!retarget) {
      return `The pull request merges into ${baseRef}, not the factory's base ${base.value}.`;
    }
    const done = await retarget(base.value);
    if (done.isErr()) {
      return `The pull request merges into ${baseRef}, not the factory's base ${base.value}, and retargeting it failed (${done.error}).`;
    }
    // The board shows the branch the pull request merges into now (issue #618).
    await record.write({ prBase: base.value });
    log.info('Issue factory retargeted a pull request to its base branch', {
      namespace: 'factory',
      runId: scope.runId,
      from: baseRef,
      to: base.value,
    });
    return null;
  }

  /**
   * The host closes the run's issue on merge only when the pull request's body
   * says so, and the agent may leave the line out (issue #787): add it. A body
   * that cannot be read or edited is logged and never stops the run.
   */
  async function closeIssueOnMerge(): Promise<void> {
    const body = pullRequest.body;
    if (scope.issueNumber === null || !body) return;
    const said = { namespace: 'factory', runId: scope.runId, issue: scope.issueNumber };
    const current = await body.read();
    if (current.isErr()) {
      log.warn("Issue factory could not read whether a pull request closes the run's issue", {
        ...said,
        error: current.error,
      });
      return;
    }
    const closing = withClosingReference(current.value, scope.repo, scope.issueNumber);
    if (closing === null) return;
    const edited = await body.write(closing);
    if (edited.isErr()) {
      log.warn("Issue factory could not make a pull request close the run's issue", {
        ...said,
        error: edited.error,
      });
      return;
    }
    log.info('Issue factory added the closing line a pull request lacked', said);
  }

  /**
   * The run's base is gone from GitHub (issue #604): it waits for a person
   * with that reason instead of retargeting its pull request at a branch that
   * does not exist. A retry after the factory's base was changed moves it to
   * the new one (`factory-run-control.ts`).
   */
  async function baseMissing(branch: string): Promise<ActionResult> {
    const reason = factoryBaseMissingText(branch);
    await record.write({ state: 'waiting_human', failureReason: reason });
    log.warn('Issue factory parked a run whose base branch no longer exists', {
      namespace: 'factory',
      runId: scope.runId,
      branch,
    });
    return { ok: false, error: reason, metadata: { outcome: 'base_missing' } };
  }

  /** The run's base when GitHub says it is gone, read now; null otherwise. */
  async function missingBaseNow(): Promise<string | null> {
    const read = target?.missingBase;
    return read ? read() : null;
  }

  /** No pull request: the agent changed nothing, or it did not open one. */
  async function withoutPullRequest(): Promise<ActionResult> {
    // A run started from another branch than its base is ahead of the base
    // before the agent commits: its own commits are the ones its start lacks.
    const ahead = await pullRequest.branchAhead();
    if (ahead.isOk() && !ahead.value) return noChange();
    return {
      ok: false,
      error: `No open pull request from the branch ${scope.branch}: the agent did not open one.`,
    };
  }

  /** The agent's pull request, pointed at the run's base and closing its issue. */
  async function withPullRequest(pr: {
    url: string;
    number: number;
    baseRef?: string;
  }): Promise<ActionResult> {
    const misdirected = await retargetIfMisdirected(pr.baseRef);
    if (misdirected) return { ok: false, error: misdirected };
    await closeIssueOnMerge();
    return { ok: true, output: pr.url, metadata: { number: pr.number } };
  }

  async function createPr(): Promise<ActionResult> {
    const found = await pullRequest.find();
    if (found.isErr()) return { ok: false, error: found.error.message };
    const pr = found.value;
    if (pr) {
      pullRequest.found(pr.url);
      // The base GitHub reports is kept for the board (issue #618), so a board
      // load never asks GitHub for it.
      await record.write({
        state: 'pr_open',
        prUrl: pr.url,
        ...(pr.baseRef !== undefined && { prBase: pr.baseRef }),
      });
    }
    const missing = await missingBaseNow();
    if (missing) return baseMissing(missing);
    return pr ? withPullRequest(pr) : withoutPullRequest();
  }

  return { createPr };
}

/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: application
 *
 * The steps a run's comment watch and a lane's share (openspec
 * factory-pr-comments, factory-delivery): reading a triage thread, counting a
 * failed attempt, and dropping what was not acted on.
 */

import type { RoleRunner } from '../role-runner/index.js';
import {
  MAX_PR_COMMENT_TRIAGES,
  type PrCommentOwner,
  type PrCommentRecord,
  type PrCommentsRepository,
} from '../runs/index.js';
import {
  PR_COMMENT_TRIAGE_TIMEOUT_MS,
  TRIAGE_READ,
  type PrCommentTriageResult,
} from './factory-pr-comments.js';

/** Where a triage the watch started stands this tick. */
export type TriagePoll =
  | { kind: 'wait' }
  | { kind: 'answer'; value: PrCommentTriageResult; threadId: string }
  | { kind: 'failed'; reason: string; threadId: string | null };

/** Why a triage thread that ended gave nothing to act on. */
function unansweredWhy(
  poll:
    | { kind: 'missing' }
    | { kind: 'ended'; status: string }
    | { kind: 'no-answer'; reason: string },
): string {
  switch (poll.kind) {
    case 'missing':
      return "the comment triage's thread is missing";
    case 'ended':
      return `the comment triage's thread ended ${poll.status}`;
    case 'no-answer':
      return `the comment triage gave no result: ${poll.reason}`;
  }
}

/**
 * Read the triage of `triaging`: its answer, a failure (no thread, no answer,
 * or still running past its time, which is abandoned), or nothing yet.
 */
export async function pollTriage(
  roles: RoleRunner,
  triaging: readonly PrCommentRecord[],
  now: number,
): Promise<TriagePoll> {
  const threadId = triaging[0]?.triageThreadId;
  if (!threadId)
    return { kind: 'failed', reason: 'the comment triage has no thread', threadId: null };
  const poll = await roles.poll(threadId, TRIAGE_READ);
  if (poll.kind === 'running') {
    const started = Date.parse(triaging[0]?.triageStartedAt ?? '');
    if (Number.isFinite(started) && now - started > PR_COMMENT_TRIAGE_TIMEOUT_MS) {
      await roles.abandon(threadId);
      return {
        kind: 'failed',
        reason: 'the comment triage did not answer in time',
        threadId: null,
      };
    }
    return { kind: 'wait' };
  }
  if (poll.kind === 'answer') return { kind: 'answer', value: poll.value, threadId };
  return { kind: 'failed', reason: unansweredWhy(poll), threadId };
}

/**
 * A triage that gave nothing: its comments go back to pending, or fail once
 * their attempts are spent. Resolves how many failed.
 */
export async function retryOrFailTriage(
  comments: PrCommentsRepository,
  triaging: readonly PrCommentRecord[],
  reason: string,
): Promise<number> {
  const spent = triaging.filter((record) => record.triageAttempts >= MAX_PR_COMMENT_TRIAGES);
  const again = triaging.filter((record) => record.triageAttempts < MAX_PR_COMMENT_TRIAGES);
  await comments.retryTriage(
    again.map((record) => record.id),
    reason,
  );
  if (spent.length > 0) {
    await comments.failed(
      spent.map((record) => record.id),
      reason,
    );
  }
  return spent.length;
}

/** The pull request merged or closed: the owner's comments not acted on are dropped. */
export async function dropUnhandled(
  comments: PrCommentsRepository,
  owner: PrCommentOwner,
): Promise<void> {
  const all = await comments.of(owner);
  if (all.isErr()) return;
  const open = all.value.filter(
    (record) => record.state === 'pending' || record.state === 'triaging',
  );
  if (open.length > 0) await comments.dropped(open.map((record) => record.id));
}

/**
 * The owner's comments grouped by state, or null when they cannot be read:
 * what each tick of a watch starts from.
 */
export async function commentsByState(
  comments: PrCommentsRepository,
  owner: PrCommentOwner,
): Promise<{
  all: PrCommentRecord[];
  inState: (state: PrCommentRecord['state']) => PrCommentRecord[];
} | null> {
  const all = await comments.of(owner);
  if (all.isErr()) return null;
  return {
    all: all.value,
    inState: (state) => all.value.filter((record) => record.state === state),
  };
}

/**
 * A triage that must not start (its stage's agent cannot run read-only,
 * openspec factory-stage-agents): the comments stay pending with the reason.
 * Whether any had another reason before, so the owner is told once per reason.
 */
export async function holdPendingForAgent(
  comments: PrCommentsRepository,
  batch: readonly PrCommentRecord[],
  reason: string,
): Promise<boolean> {
  const noted = await comments.notePendingFailure(
    batch.map((record) => record.id),
    reason,
  );
  return noted.isOk() && noted.value > 0;
}

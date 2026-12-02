/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: application
 *
 * What people and listed bots wrote on a factory run's pull request (openspec
 * factory-pr-comments, D2): one row per GitHub comment, recorded once (the
 * unique index on run, kind and GitHub id), and a state machine:
 *
 *   pending ──▶ triaging ──▶ addressing ──▶ addressed
 *      ▲           │              └───────▶ failed
 *      └───────────┤   (no answer: back to pending, then failed after 2 attempts)
 *                  ├──▶ answered
 *                  └──▶ failed
 *   pending ──▶ dropped   (the run ended before it was handled)
 *
 * Every write is a compare-and-set on the stored state (`TRANSITIONS`), with
 * its row count checked. `body` is untrusted text: only the read-only comment
 * triage reads it, as a role input.
 */

import { errorMessage } from '@funny/shared/errors';
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { ResultAsync } from 'neverthrow';

import { db } from '../../../db/index.js';
import { factoryPrComments } from '../../../db/schema.js';

export type PrCommentKind = 'review' | 'review_comment' | 'issue_comment';

export type PrCommentState =
  | 'pending'
  | 'triaging'
  | 'answered'
  | 'addressing'
  | 'addressed'
  | 'failed'
  | 'dropped';

export type PrCommentDecision = 'change' | 'answer' | 'decline' | 'clarify' | 'no_action';

/** Each state a write may move a comment to, and the states it may move from. */
export const PR_COMMENT_TRANSITIONS = {
  triaging: ['pending'],
  pending: ['triaging'],
  answered: ['triaging'],
  addressing: ['triaging'],
  addressed: ['addressing'],
  failed: ['triaging', 'addressing'],
  dropped: ['pending', 'triaging'],
} as const satisfies Record<Exclude<PrCommentState, never>, readonly PrCommentState[]>;

/** The states a comment has not been acted on in: they hold the merge (D4). */
export const PR_COMMENT_UNHANDLED: readonly PrCommentState[] = ['pending', 'triaging'];

/** A triage of a comment is tried this many times before it fails (D8). */
export const MAX_PR_COMMENT_TRIAGES = 2;

/** At most this much of a comment's body is stored. */
export const MAX_PR_COMMENT_BODY = 8000;

const STATES: readonly PrCommentState[] = [
  'pending',
  'triaging',
  'answered',
  'addressing',
  'addressed',
  'failed',
  'dropped',
];
const KINDS: readonly PrCommentKind[] = ['review', 'review_comment', 'issue_comment'];
const DECISIONS: readonly PrCommentDecision[] = [
  'change',
  'answer',
  'decline',
  'clarify',
  'no_action',
];

export interface PrCommentRecord {
  id: string;
  runId: string;
  factoryId: string;
  kind: PrCommentKind;
  githubId: number;
  author: string;
  body: string;
  url: string;
  path: string | null;
  line: number | null;
  reviewState: string | null;
  createdAt: string;
  state: PrCommentState;
  decision: PrCommentDecision | null;
  reply: string | null;
  change: string | null;
  triageThreadId: string | null;
  triageStartedAt: string | null;
  triageAttempts: number;
  round: number | null;
  sentAt: string | null;
  sentFromSha: string | null;
  addressedSha: string | null;
  failure: string | null;
}

/** A comment as GitHub has it, to record. */
export interface NewPrComment {
  kind: PrCommentKind;
  githubId: number;
  author: string;
  body: string;
  url: string;
  path: string | null;
  line: number | null;
  reviewState: string | null;
  createdAt: string;
}

export type PrCommentsError = { kind: 'storage'; message: string };

type Row = typeof factoryPrComments.$inferSelect;

const storage = (cause: unknown): PrCommentsError => ({
  kind: 'storage',
  message: errorMessage(cause),
});

const toRecord = (row: Row): PrCommentRecord => ({
  id: row.id,
  runId: row.runId,
  factoryId: row.factoryId,
  kind: KINDS.find((kind) => kind === row.kind) ?? 'issue_comment',
  githubId: Number(row.githubId),
  author: row.author,
  body: row.body,
  url: row.url,
  path: row.path ?? null,
  line: row.line ?? null,
  reviewState: row.reviewState ?? null,
  createdAt: row.createdAt,
  // An unknown stored state is treated as finished: it holds nothing and is not acted on.
  state: STATES.find((state) => state === row.state) ?? 'failed',
  decision: DECISIONS.find((decision) => decision === row.decision) ?? null,
  reply: row.reply ?? null,
  change: row.change ?? null,
  triageThreadId: row.triageThreadId ?? null,
  triageStartedAt: row.triageStartedAt ?? null,
  triageAttempts: row.triageAttempts,
  round: row.round ?? null,
  sentAt: row.sentAt ?? null,
  sentFromSha: row.sentFromSha ?? null,
  addressedSha: row.addressedSha ?? null,
  failure: row.failure ?? null,
});

/** The fields a move may write besides the state. */
type MoveFields = Partial<
  Pick<
    Row,
    | 'decision'
    | 'reply'
    | 'change'
    | 'triageThreadId'
    | 'triageStartedAt'
    | 'triageAttempts'
    | 'round'
    | 'sentAt'
    | 'sentFromSha'
    | 'addressedSha'
    | 'failure'
  >
>;

export function createPrCommentsRepository(
  deps: { newId: () => string; now: () => string } = {
    newId: () => crypto.randomUUID(),
    now: () => new Date().toISOString(),
  },
) {
  /**
   * Move the comments `ids` to `to`, only from the states its transition
   * allows; answers how many moved.
   */
  function move(
    ids: readonly string[],
    to: keyof typeof PR_COMMENT_TRANSITIONS,
    fields: MoveFields = {},
  ): ResultAsync<number, PrCommentsError> {
    if (ids.length === 0) return ResultAsync.fromSafePromise(Promise.resolve(0));
    const from: readonly string[] = PR_COMMENT_TRANSITIONS[to];
    return ResultAsync.fromPromise(
      db
        .update(factoryPrComments)
        .set({ ...fields, state: to, updatedAt: deps.now() })
        .where(
          and(inArray(factoryPrComments.id, [...ids]), inArray(factoryPrComments.state, [...from])),
        )
        .returning({ id: factoryPrComments.id }),
      storage,
    ).map((rows) => rows.length);
  }

  return {
    /** Record the comments not recorded yet on `run`; answers how many were new. */
    record(
      run: { id: string; factoryId: string },
      comments: readonly NewPrComment[],
    ): ResultAsync<number, PrCommentsError> {
      if (comments.length === 0) return ResultAsync.fromSafePromise(Promise.resolve(0));
      const now = deps.now();
      return ResultAsync.fromPromise(
        db
          .insert(factoryPrComments)
          .values(
            comments.map((comment) => ({
              id: deps.newId(),
              runId: run.id,
              factoryId: run.factoryId,
              kind: comment.kind,
              githubId: String(comment.githubId),
              author: comment.author,
              body: comment.body.slice(0, MAX_PR_COMMENT_BODY),
              url: comment.url,
              path: comment.path,
              line: comment.line,
              reviewState: comment.reviewState,
              createdAt: comment.createdAt,
              state: 'pending',
              triageAttempts: 0,
              updatedAt: now,
            })),
          )
          .onConflictDoNothing()
          .returning({ id: factoryPrComments.id }),
        storage,
      ).map((rows) => rows.length);
    },

    /** The comments of a run, oldest first. */
    ofRun(runId: string): ResultAsync<PrCommentRecord[], PrCommentsError> {
      return ResultAsync.fromPromise(
        db
          .select()
          .from(factoryPrComments)
          .where(eq(factoryPrComments.runId, runId))
          .orderBy(asc(factoryPrComments.createdAt)),
        storage,
      ).map((rows) => rows.map(toRecord));
    },

    /** Whether the run has a comment it has not acted on (what holds its merge). */
    hasUnhandled(runId: string): ResultAsync<boolean, PrCommentsError> {
      return ResultAsync.fromPromise(
        db
          .select({ id: factoryPrComments.id })
          .from(factoryPrComments)
          .where(
            and(
              eq(factoryPrComments.runId, runId),
              inArray(factoryPrComments.state, [...PR_COMMENT_UNHANDLED]),
            ),
          )
          .limit(1),
        storage,
      ).map((rows) => rows.length > 0);
    },

    /** The rounds of changes the run has sent to its implementer. */
    roundsOf(runId: string): ResultAsync<number, PrCommentsError> {
      return ResultAsync.fromPromise(
        db
          .select({ round: sql<number | null>`max(${factoryPrComments.round})` })
          .from(factoryPrComments)
          .where(and(eq(factoryPrComments.runId, runId), isNotNull(factoryPrComments.round))),
        storage,
      ).map((rows) => Number(rows[0]?.round ?? 0));
    },

    /** Start a triage of pending comments on `threadId`. */
    startTriage(ids: readonly string[], threadId: string, attempts: Map<string, number>) {
      const startedAt = deps.now();
      // Each comment counts its own attempt: one at a time, so a count is never shared.
      return ResultAsync.combine(
        ids.map((id) =>
          move([id], 'triaging', {
            triageThreadId: threadId,
            triageStartedAt: startedAt,
            triageAttempts: (attempts.get(id) ?? 0) + 1,
          }),
        ),
      ).map((moved) => moved.reduce((sum, n) => sum + n, 0));
    },

    /**
     * A triage gave no answer: back to pending to be tried again. The thread
     * stays named, so the next attempt counts as a new round and never adopts it.
     */
    retryTriage: (ids: readonly string[], failure: string) => move(ids, 'pending', { failure }),

    /** Triage answered: nothing for the implementer (a reply was posted, or none was needed). */
    answered: (id: string, decision: PrCommentDecision, reply: string | null) =>
      move([id], 'answered', { decision, reply, failure: null }),

    /** Triage asked for a change: sent to the implementer in `round`. */
    addressing: (
      id: string,
      fields: { change: string; round: number; sentAt: string; sentFromSha: string | null },
    ) => move([id], 'addressing', { decision: 'change', failure: null, ...fields }),

    addressed: (ids: readonly string[], sha: string) =>
      move(ids, 'addressed', { addressedSha: sha }),

    failed: (ids: readonly string[], failure: string) => move(ids, 'failed', { failure }),

    /** The run ended before these were handled. */
    dropped: (ids: readonly string[]) => move(ids, 'dropped'),
  };
}

export type PrCommentsRepository = ReturnType<typeof createPrCommentsRepository>;

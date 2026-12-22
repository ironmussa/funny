/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: application
 *
 * What people and listed bots wrote on a factory run's pull request (openspec
 * factory-pr-comments, D2), or on a lane's finish pull request (openspec
 * factory-delivery, D5): one row per GitHub comment, owned by exactly one run
 * or lane, recorded once (the unique indexes on owner, kind and GitHub id), and
 * a state machine:
 *
 *   pending ──▶ triaging ──▶ addressing ──▶ addressed
 *      ▲           │              └───────▶ failed
 *      └───────────┤   (no answer: back to pending, then failed after 2 attempts)
 *                  ├──▶ answered
 *                  └──▶ failed
 *   pending ──▶ dropped   (the run ended before it was handled)
 *
 * For a lane, `addressing` means a follow-up issue was opened for the change
 * (`issueNumber`), and `addressed` that its run merged into the lane and the
 * finish pull request was rebuilt.
 *
 * Every write is a compare-and-set on the stored state (`TRANSITIONS`), with
 * its row count checked. `body` is untrusted text: only the read-only comment
 * triage reads it, as a role input.
 */

import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { and, asc, eq, gte, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { ResultAsync } from 'neverthrow';
import { z } from 'zod';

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
const PR_COMMENT_TRANSITIONS = {
  triaging: ['pending'],
  pending: ['triaging'],
  answered: ['triaging'],
  addressing: ['triaging'],
  addressed: ['addressing'],
  failed: ['triaging', 'addressing'],
  dropped: ['pending', 'triaging'],
} as const satisfies Record<Exclude<PrCommentState, never>, readonly PrCommentState[]>;

/** The states a comment has not been acted on in: they hold the merge (D4). */
const PR_COMMENT_UNHANDLED: readonly PrCommentState[] = ['pending', 'triaging'];

/** A triage of a comment is tried this many times before it fails (D8). */
export const MAX_PR_COMMENT_TRIAGES = 2;

/** At most this much of a comment's body is stored. */
const MAX_PR_COMMENT_BODY = 8000;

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

/** Who a comment belongs to: a run's pull request, or a lane's finish pull request. */
export type PrCommentOwner = { runId: string } | { laneId: string };

export interface PrCommentRecord {
  id: string;
  /** The run whose pull request it is on; null for a lane's. */
  runId: string | null;
  /** The lane whose finish pull request it is on; null for a run's. */
  laneId: string | null;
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
  /** The (first) follow-up issue a lane's change was opened as. */
  issueNumber: number | null;
  /** Every follow-up issue a lane's change was opened as, in order. */
  followUpIssues: number[];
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

/** The follow-up issues stored as a JSON array; anything else reads as none. */
const storedIssues = z.array(z.number().int().positive());

function readIssues(text: string | null): number[] {
  if (!text) return [];
  const parsed = parseStoredJson(storedIssues, text, 'pull request comment follow-up issues');
  return parsed.ok ? parsed.value : [];
}

const toRecord = ({
  githubId,
  kind,
  state,
  decision,
  followUpIssues,
  updatedAt: _at,
  ...row
}: Row): PrCommentRecord => ({
  ...row,
  followUpIssues: readIssues(followUpIssues ?? null),
  kind: KINDS.find((one) => one === kind) ?? 'issue_comment',
  githubId: Number(githubId),
  // An unknown stored state is treated as finished: it holds nothing and is not acted on.
  state: STATES.find((one) => one === state) ?? 'failed',
  decision: DECISIONS.find((one) => one === decision) ?? null,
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
    | 'issueNumber'
    | 'failure'
  >
>;

/** The rows of `owner`. */
const ownedBy = (owner: PrCommentOwner) =>
  'runId' in owner
    ? eq(factoryPrComments.runId, owner.runId)
    : eq(factoryPrComments.laneId, owner.laneId);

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

  function of(owner: PrCommentOwner): ResultAsync<PrCommentRecord[], PrCommentsError> {
    return ResultAsync.fromPromise(
      db
        .select()
        .from(factoryPrComments)
        .where(ownedBy(owner))
        .orderBy(asc(factoryPrComments.createdAt)),
      storage,
    ).map((rows) => rows.map(toRecord));
  }

  return {
    /**
     * Record the comments not recorded yet on a run's pull request (`run`) or
     * a lane's finish pull request (`{ laneId, factoryId }`); answers how many
     * were new.
     */
    record(
      owner: { id: string; factoryId: string } | { laneId: string; factoryId: string },
      comments: readonly NewPrComment[],
    ): ResultAsync<number, PrCommentsError> {
      const ownerColumns =
        'laneId' in owner
          ? { runId: null, laneId: owner.laneId }
          : { runId: owner.id, laneId: null };
      if (comments.length === 0) return ResultAsync.fromSafePromise(Promise.resolve(0));
      const now = deps.now();
      return ResultAsync.fromPromise(
        db
          .insert(factoryPrComments)
          .values(
            comments.map((comment) => ({
              id: deps.newId(),
              ...ownerColumns,
              factoryId: owner.factoryId,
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
    ofRun: (runId: string) => of({ runId }),

    /** The comments of a run's or a lane's pull request, oldest first. */
    of,

    /**
     * How many follow-up issues a lane's comments opened since `since` (ISO):
     * what its daily limit counts (openspec factory-delivery, D5).
     */
    issuesOpenedSince(laneId: string, since: string): ResultAsync<number, PrCommentsError> {
      return ResultAsync.fromPromise(
        db
          .select({
            issueNumber: factoryPrComments.issueNumber,
            followUpIssues: factoryPrComments.followUpIssues,
          })
          .from(factoryPrComments)
          .where(
            and(
              eq(factoryPrComments.laneId, laneId),
              eq(factoryPrComments.decision, 'change'),
              isNotNull(factoryPrComments.sentAt),
              gte(factoryPrComments.sentAt, since),
            ),
          ),
        storage,
      ).map((rows) =>
        rows.reduce((sum, row) => {
          const issues = readIssues(row.followUpIssues ?? null);
          // A claim not answered yet counts as one: it is about to open an issue.
          return sum + Math.max(1, issues.length);
        }, 0),
      );
    },

    /** Whether the run has a comment it has not acted on (what holds its merge). */
    hasUnhandled(runId: string): ResultAsync<boolean, PrCommentsError> {
      return ResultAsync.fromPromise(
        db
          .select({ id: factoryPrComments.id })
          .from(factoryPrComments)
          .where(
            and(ownedBy({ runId }), inArray(factoryPrComments.state, [...PR_COMMENT_UNHANDLED])),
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

    /**
     * Why a triage of these pending comments could not start (a read-only
     * stage on a provider that cannot run read-only, openspec
     * factory-stage-agents). No transition: they stay pending, holding the
     * merge, and are triaged once the setting is fixed. Answers how many rows
     * had another reason before, so the owner is told once per new reason.
     */
    notePendingFailure: (ids: readonly string[], failure: string) =>
      ids.length === 0
        ? ResultAsync.fromSafePromise(Promise.resolve(0))
        : ResultAsync.fromPromise(
            db
              .update(factoryPrComments)
              .set({ failure, updatedAt: deps.now() })
              .where(
                and(
                  inArray(factoryPrComments.id, [...ids]),
                  eq(factoryPrComments.state, 'pending'),
                  or(isNull(factoryPrComments.failure), ne(factoryPrComments.failure, failure)),
                ),
              )
              .returning({ id: factoryPrComments.id }),
            storage,
          ).map((rows) => rows.length),

    /** Triage answered: nothing for the implementer (a reply was posted, or none was needed). */
    answered: (id: string, decision: PrCommentDecision, reply: string | null) =>
      move([id], 'answered', { decision, reply, failure: null }),

    /** Triage asked for a change: sent to the implementer in `round`. */
    addressing: (
      id: string,
      fields: { change: string; round: number; sentAt: string; sentFromSha: string | null },
    ) => move([id], 'addressing', { decision: 'change', failure: null, ...fields }),

    /**
     * A lane's requested change is claimed for a follow-up issue before the
     * issue is opened (at most one issue per comment, even across a crash);
     * `issueNumber` is set once GitHub answered.
     */
    claimFollowUp: (id: string, fields: { change: string; reply: string | null; sentAt: string }) =>
      move([id], 'addressing', { decision: 'change', failure: null, ...fields }),

    /**
     * The follow-up issues a claimed change was opened as so far, in order
     * (only while it is addressing); the first is also `issueNumber`.
     */
    setIssues(id: string, issues: readonly number[]): ResultAsync<number, PrCommentsError> {
      return ResultAsync.fromPromise(
        db
          .update(factoryPrComments)
          .set({
            issueNumber: issues[0] ?? null,
            followUpIssues: JSON.stringify(issues),
            updatedAt: deps.now(),
          })
          .where(and(eq(factoryPrComments.id, id), eq(factoryPrComments.state, 'addressing')))
          .returning({ id: factoryPrComments.id }),
        storage,
      ).map((rows) => rows.length);
    },

    addressed: (ids: readonly string[], sha: string | null) =>
      move(ids, 'addressed', { addressedSha: sha }),

    failed: (ids: readonly string[], failure: string) => move(ids, 'failed', { failure }),

    /** The run ended before these were handled. */
    dropped: (ids: readonly string[]) => move(ids, 'dropped'),
  };
}

export type PrCommentsRepository = ReturnType<typeof createPrCommentsRepository>;

/**
 * The comments gate of a merge: whether the run's pull request has a comment
 * the factory has not acted on. A store that cannot be read holds the merge:
 * what was not read was not checked.
 */
export async function hasUnhandledComments(runId: string): Promise<boolean> {
  const held = await createPrCommentsRepository().hasUnhandled(runId);
  return held.isErr() || held.value;
}

/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * Declared human gates (`approval` steps) in a factory flow (openspec
 * factory-definition-and-measurement, D4).
 *
 * State machine:
 *   open ──▶ approved   (member approves in browser for matching headSha)
 *   open ──▶ rejected   (member rejects in browser for matching headSha)
 *   open ──▶ timed_out  (expiresAt passed without an answer)
 *   open ──▶ open       (approved after the pull request moved: the gate now names the new head)
 *
 * Every transition is written with a compare-and-set (`WHERE id = ? AND state = 'open'`).
 */

import { randomUUID } from 'node:crypto';

import type {
  FactoryGateAnswer,
  FactoryGateDecision,
  FactoryGateState,
} from '@funny/shared/contracts/factory-gates';
import { errorMessage } from '@funny/shared/errors';
import { and, asc, eq, isNotNull, isNull, lte } from 'drizzle-orm';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { db } from '../../../db/index.js';
import { factoryGateAnswers, factoryRuns } from '../../../db/schema.js';
import { noticeFactoryChange } from '../notices/index.js';

/** Look up the factoryId for a runId (gates don't store it). */
async function factoryIdOf(runId: string): Promise<string | null> {
  const [row] = await db
    .select({ factoryId: factoryRuns.factoryId })
    .from(factoryRuns)
    .where(eq(factoryRuns.id, runId))
    .limit(1);
  return row?.factoryId ?? null;
}

function noticeGateChange(runId: string): void {
  void factoryIdOf(runId).then((fid) => {
    if (fid) noticeFactoryChange({ factoryId: fid, runId, kind: 'gate' });
  });
}

const FACTORY_GATE_TRANSITIONS = {
  approve: { from: 'open' as const, to: 'approved' as const },
  reject: { from: 'open' as const, to: 'rejected' as const },
  timeout: { from: 'open' as const, to: 'timed_out' as const },
} as const;

export type FactoryGateError =
  | { kind: 'not-found'; message: string }
  | { kind: 'already-answered'; message: string; current: FactoryGateAnswer }
  | { kind: 'head-moved'; message: string; currentSha: string }
  | { kind: 'head-unknown'; message: string }
  | { kind: 'storage'; message: string };

type Row = typeof factoryGateAnswers.$inferSelect;

const storage = (cause: unknown): FactoryGateError => ({
  kind: 'storage',
  message: errorMessage(cause),
});

function stateOf(raw: string): FactoryGateState {
  if (raw === 'approved' || raw === 'rejected' || raw === 'timed_out') return raw;
  return 'open';
}

function toView(row: Row): FactoryGateAnswer {
  return {
    id: row.id,
    runId: row.runId,
    stepId: row.stepId,
    visit: row.visit,
    message: row.message,
    state: stateOf(row.state),
    headSha: row.headSha ?? null,
    answeredBy: row.answeredBy ?? null,
    comment: row.comment ?? null,
    openedAt: row.openedAt,
    expiresAt: row.expiresAt ?? null,
    answeredAt: row.answeredAt ?? null,
  };
}

export interface OpenGateInput {
  runId: string;
  stepId: string;
  visit?: string;
  message: string;
  headSha?: string | null;
  expiresAt?: string | null;
}

export interface AnswerGateInput {
  gateId: string;
  runId: string;
  decision: FactoryGateDecision;
  userId: string;
  comment?: string | null;
  expectedSha?: string | null;
  /**
   * The pull request's head as the host says it now, null when it could not be
   * read: an approval of a gate that names a commit needs it to be that one.
   */
  currentHead: string | null;
}

export interface FactoryGatesDeps {
  newId?: () => string;
  now?: () => Date;
}

export function createFactoryGatesRepository(deps: FactoryGatesDeps = {}) {
  const newId = deps.newId ?? randomUUID;
  const now = deps.now ?? (() => new Date());

  const findById = (gateId: string): ResultAsync<FactoryGateAnswer | null, FactoryGateError> =>
    ResultAsync.fromPromise(
      db.select().from(factoryGateAnswers).where(eq(factoryGateAnswers.id, gateId)),
      storage,
    ).map(([row]) => (row ? toView(row) : null));

  const findByStep = (
    runId: string,
    stepId: string,
    visit: string,
  ): ResultAsync<FactoryGateAnswer | null, FactoryGateError> =>
    ResultAsync.fromPromise(
      db
        .select()
        .from(factoryGateAnswers)
        .where(
          and(
            eq(factoryGateAnswers.runId, runId),
            eq(factoryGateAnswers.stepId, stepId),
            eq(factoryGateAnswers.visit, visit),
          ),
        ),
      storage,
    ).map(([row]) => (row ? toView(row) : null));

  const headMoved = (currentSha: string): FactoryGateError => ({
    kind: 'head-moved',
    message: `The pull request head moved to ${currentSha.slice(0, 7)}. Reload and review the current commit before answering.`,
    currentSha,
  });

  /** Name the new head on a gate still open for the old one, so a member can answer for it. */
  const moveHead = (
    gate: FactoryGateAnswer,
    currentSha: string,
  ): ResultAsync<never, FactoryGateError> =>
    ResultAsync.fromPromise(
      db
        .update(factoryGateAnswers)
        .set({ headSha: currentSha })
        .where(
          and(
            eq(factoryGateAnswers.id, gate.id),
            eq(factoryGateAnswers.state, 'open'),
            eq(factoryGateAnswers.headSha, gate.headSha ?? ''),
          ),
        ),
      storage,
    ).andThen(() => {
      noticeGateChange(gate.runId);
      return errAsync<never, FactoryGateError>(headMoved(currentSha));
    });

  return {
    get: findById,

    /** Idempotently open a gate for `(runId, stepId, visit)`. Returns the existing row if already opened. */
    open(input: OpenGateInput): ResultAsync<FactoryGateAnswer, FactoryGateError> {
      const visit = input.visit ?? '1';
      return findByStep(input.runId, input.stepId, visit).andThen((existing) => {
        if (existing) return okAsync(existing);
        const row: typeof factoryGateAnswers.$inferInsert = {
          id: newId(),
          runId: input.runId,
          stepId: input.stepId,
          visit,
          message: input.message,
          state: 'open',
          headSha: input.headSha ?? null,
          answeredBy: null,
          comment: null,
          openedAt: now().toISOString(),
          expiresAt: input.expiresAt ?? null,
          answeredAt: null,
        };
        return ResultAsync.fromPromise(
          db.insert(factoryGateAnswers).values(row).onConflictDoNothing(),
          storage,
        )
          .andThen(() => findByStep(input.runId, input.stepId, visit))
          .andThen((stored) => {
            if (!stored) {
              return errAsync<FactoryGateAnswer, FactoryGateError>(
                storage(new Error('Failed to read opened gate')),
              );
            }
            noticeGateChange(input.runId);
            return okAsync(stored);
          });
      });
    },

    /**
     * Answer an open gate by compare-and-set (`open -> approved | rejected`).
     * Refuses if the gate is not open, if `headSha` moved from `expectedSha`, or,
     * for an approval, if the pull request's head is not (or may not be) `headSha`.
     */
    answer(input: AnswerGateInput): ResultAsync<FactoryGateAnswer, FactoryGateError> {
      return findById(input.gateId).andThen((gate) => {
        if (!gate || gate.runId !== input.runId) {
          return errAsync<FactoryGateAnswer, FactoryGateError>({
            kind: 'not-found',
            message: 'Gate not found',
          });
        }
        if (gate.state !== 'open') {
          return errAsync<FactoryGateAnswer, FactoryGateError>({
            kind: 'already-answered',
            message: `This gate was already ${gate.state}.`,
            current: gate,
          });
        }
        if (gate.headSha && input.expectedSha !== gate.headSha) {
          return errAsync<FactoryGateAnswer, FactoryGateError>(headMoved(gate.headSha));
        }
        if (gate.headSha && input.decision === 'approved') {
          if (!input.currentHead) {
            return errAsync<FactoryGateAnswer, FactoryGateError>({
              kind: 'head-unknown',
              message: 'The pull request could not be read, so nothing was approved. Try again.',
            });
          }
          if (input.currentHead !== gate.headSha) return moveHead(gate, input.currentHead);
        }

        const transition =
          input.decision === 'approved'
            ? FACTORY_GATE_TRANSITIONS.approve
            : FACTORY_GATE_TRANSITIONS.reject;
        const answeredAt = now().toISOString();

        return ResultAsync.fromPromise(
          db
            .update(factoryGateAnswers)
            .set({
              state: transition.to,
              answeredBy: input.userId,
              comment: input.comment ?? null,
              answeredAt,
            })
            .where(
              and(
                eq(factoryGateAnswers.id, gate.id),
                eq(factoryGateAnswers.state, transition.from),
                gate.headSha
                  ? eq(factoryGateAnswers.headSha, gate.headSha)
                  : isNull(factoryGateAnswers.headSha),
              ),
            )
            .returning({ id: factoryGateAnswers.id }),
          storage,
        ).andThen((updated) => {
          if (updated.length > 0) noticeGateChange(input.runId);
          if (updated.length === 0) {
            return findById(gate.id).andThen((current) =>
              errAsync<FactoryGateAnswer, FactoryGateError>({
                kind: 'already-answered',
                message: 'This gate was already answered.',
                current: current ?? gate,
              }),
            );
          }
          return findById(gate.id).andThen((settled) =>
            settled
              ? okAsync(settled)
              : errAsync<FactoryGateAnswer, FactoryGateError>(
                  storage(new Error('Failed to read answered gate')),
                ),
          );
        });
      });
    },

    /** Close all open gates whose `expiresAt <= currentTime` (`open -> timed_out`). */
    expireDue(at: Date = now()): ResultAsync<FactoryGateAnswer[], FactoryGateError> {
      const iso = at.toISOString();
      const transition = FACTORY_GATE_TRANSITIONS.timeout;
      return ResultAsync.fromPromise(
        db
          .update(factoryGateAnswers)
          .set({ state: transition.to, answeredAt: iso })
          .where(
            and(
              eq(factoryGateAnswers.state, transition.from),
              isNotNull(factoryGateAnswers.expiresAt),
              lte(factoryGateAnswers.expiresAt, iso),
            ),
          )
          .returning(),
        storage,
      ).map((rows) => {
        const views = rows.map(toView);
        for (const view of views) noticeGateChange(view.runId);
        return views;
      });
    },

    listForRun(runId: string): ResultAsync<FactoryGateAnswer[], FactoryGateError> {
      return ResultAsync.fromPromise(
        db
          .select()
          .from(factoryGateAnswers)
          .where(eq(factoryGateAnswers.runId, runId))
          .orderBy(asc(factoryGateAnswers.openedAt)),
        storage,
      ).map((rows) => rows.map(toView));
    },

    openForRun(runId: string): ResultAsync<FactoryGateAnswer | null, FactoryGateError> {
      return ResultAsync.fromPromise(
        db
          .select()
          .from(factoryGateAnswers)
          .where(and(eq(factoryGateAnswers.runId, runId), eq(factoryGateAnswers.state, 'open')))
          .orderBy(asc(factoryGateAnswers.openedAt)),
        storage,
      ).map(([row]) => (row ? toView(row) : null));
    },
  };
}

export type FactoryGatesRepository = ReturnType<typeof createFactoryGatesRepository>;

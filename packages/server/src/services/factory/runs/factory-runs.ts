/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: application
 *
 * Factory runs (change issue-factory): one row per admitted issue, holding the
 * run's state, its PR and the thread ids of its thread steps. The watcher reads
 * `activeByIssue` for admission (one run per issue) and the Factory tab lists
 * them per factory.
 *
 * Issues sent from funny (change factory-manual-queue) wait in `requested`: a
 * non-terminal state, so the one-run-per-issue index already holds the issue,
 * but neither in flight (nothing drives it) nor holding a concurrency slot.
 * Leaving the queue is a compare-and-set (`QUEUE_TRANSITIONS`), and so is
 * every state a flow writes after that (`FLOW_TRANSITIONS`, `STAGE_TRANSITIONS`):
 * no method writes a run's state by its id alone.
 */
import {
  FACTORY_RUN_MARK_DONE_STATES,
  type FactoryMemberChangeKind,
  type FactoryRiskWaiver,
} from '@funny/shared/contracts/factory';
import {
  ACCOUNT_LIMIT_WAIT,
  accountLimitReason,
  encodeFactoryRunReason,
  FACTORY_RUN_REASON_TEXT,
  RUNNER_INTERRUPTED_WAIT,
} from '@funny/shared/contracts/factory-run-vocabulary';
import { and, eq, inArray, isNull, like, or } from 'drizzle-orm';
import { okAsync, ResultAsync } from 'neverthrow';

import { db } from '../../../db/index.js';
import { factoryRuns } from '../../../db/schema.js';
import { noticeFactoryChange } from '../notices/index.js';
import { recordRunCost } from './factory-run-cost.js';
import { mergeApprovalOperations } from './factory-runs-approvals.js';
import {
  changesFor,
  newRunRow,
  NO_ISSUE,
  IN_FLIGHT_STATES,
  STAGE_TRANSITIONS,
  storage,
  toView,
  triggerFieldsOf,
  type FactoryRunsError,
  type FactoryRunStage,
  type FactoryRunView,
  type StartRunInput,
  type UpdateRunInput,
} from './factory-runs-model.js';
import { parkedOperations } from './factory-runs-parked.js';
import { queueOperations } from './factory-runs-queue.js';
import { inFlight, runReadOperations } from './factory-runs-reads.js';
import { specOperations } from './factory-runs-spec.js';
import {
  afterStateWrite,
  countSlotHolders,
  NO_FREE_SLOT,
  refusedFlowWrite,
  updateFrom,
  withFreeSlot,
  writeAlongFlow,
  writeLiveRun,
} from './factory-runs-writes.js';

export {
  awaitsPullRequest,
  factoryRunBranch,
  factoryRunLabel,
  flowTransitionFrom,
  HIGH_RISK_HOLD,
  IN_FLIGHT_STATES,
  parseStoredInputs,
  REOPENED_STEP,
  threadsOf,
  withReviewVerdict,
  type FactoryRunsError,
  type FactoryRunStage,
  type FactoryRunState,
  type FactoryRunView,
  type RegressionProofRecord,
  type StartRunInput,
  type UpdateRunInput,
} from './factory-runs-model.js';
export { NO_FREE_SLOT } from './factory-runs-writes.js';

export function createFactoryRunsRepository(
  deps: { newId: () => string } = { newId: () => crypto.randomUUID() },
) {
  /** Insert a run row as given. */
  const insertRun = (input: StartRunInput): ResultAsync<FactoryRunView, FactoryRunsError> => {
    const state = input.state ?? 'queued';
    const row = newRunRow({
      id: deps.newId(),
      factoryId: input.factoryId,
      issueNumber: input.issueNumber ?? NO_ISSUE,
      issueTitle: input.issueTitle ?? null,
      state,
      currentStep: input.currentStep ?? null,
      threadIds: JSON.stringify(input.threadIds ?? []),
      source: input.source ?? 'label',
      flowName: input.flowName ?? null,
      admittedAt: state === 'requested' ? null : new Date().toISOString(),
      baseBranch: input.baseBranch ?? null,
      lane: input.lane ?? null,
      ...triggerFieldsOf(input),
    });
    return ResultAsync.fromPromise(db.insert(factoryRuns).values(row), storage).map(() => {
      noticeFactoryChange({ factoryId: input.factoryId, runId: row.id, kind: 'run' });
      return toView(row);
    });
  };

  return {
    ...runReadOperations(),

    inFlight,

    /**
     * How many runs hold a concurrency slot: in flight but not `preparing`
     * (openspec worktree-setup-queue, D8).
     */
    countActive(factoryId: string): ResultAsync<number, FactoryRunsError> {
      return ResultAsync.fromPromise(countSlotHolders(factoryId), storage);
    },

    /**
     * Record a labelled issue's run in flight (`queued`) when the factory has a
     * free slot (`withFreeSlot`); `NO_FREE_SLOT` otherwise. The unique index
     * refuses it while another run of the issue is open (a storage error).
     */
    startInFlight(
      input: Omit<StartRunInput, 'state'>,
    ): ResultAsync<FactoryRunView | typeof NO_FREE_SLOT, FactoryRunsError> {
      return withFreeSlot(input.factoryId, async () => {
        const started = await insertRun({ ...input, state: 'queued' });
        if (started.isErr()) throw new Error(started.error.message);
        return started.value;
      });
    },

    /**
     * A preparing run whose worktree is ready takes a slot and moves to
     * `working` (openspec worktree-setup-queue, D9): a compare-and-set from
     * `preparing` under `withFreeSlot`. `NO_FREE_SLOT` while the factory's
     * slots are taken; false when the run is no longer preparing.
     */
    takeSlotFromPreparing(
      factoryId: string,
      runId: string,
    ): ResultAsync<boolean | typeof NO_FREE_SLOT, FactoryRunsError> {
      return withFreeSlot(factoryId, async () => {
        const moved = await updateFrom(runId, { state: 'working', failureReason: null }, [
          'preparing',
        ]);
        if (moved.isErr()) throw new Error(moved.error.message);
        if (moved.value) await afterStateWrite(runId, { state: 'working' }, true);
        return moved.value;
      });
    },

    /**
     * A preparing run whose agent already started (a runner that does not
     * hold agents) moves to `working` without a slot check: a brief overshoot
     * during a rollout, never a second agent.
     */
    adoptStartedFromPreparing(runId: string): ResultAsync<boolean, FactoryRunsError> {
      return updateFrom(runId, { state: 'working', failureReason: null }, ['preparing']).andThen(
        (moved) => afterStateWrite(runId, { state: 'working' }, moved),
      );
    },

    /** Why a preparing run waits (its queue place, or ready), only while it is `preparing`. */
    writePreparingReason(runId: string, reason: string): ResultAsync<boolean, FactoryRunsError> {
      return updateFrom(runId, { failureReason: reason }, ['preparing']);
    },

    /** How many runs of `factoryId` are preparing, and how many of them are ready for a slot. */
    countPreparing(
      factoryId: string,
    ): ResultAsync<{ preparing: number; ready: number }, FactoryRunsError> {
      return ResultAsync.fromPromise(
        db
          .select({ reason: factoryRuns.failureReason })
          .from(factoryRuns)
          .where(and(eq(factoryRuns.factoryId, factoryId), eq(factoryRuns.state, 'preparing'))),
        storage,
      ).map((rows) => ({
        preparing: rows.length,
        ready: rows.filter((row) => row.reason === FACTORY_RUN_REASON_TEXT['preparing-ready'])
          .length,
      }));
    },

    /**
     * Record a run as given, without checking the factory's capacity: for a
     * run that holds no slot. A run put in flight goes through `startInFlight`.
     */
    start: (input: StartRunInput) => insertRun(input),

    ...queueOperations(deps.newId),

    /**
     * Record fields that are not the run's state, whatever the state is (the
     * run it is stacked on). A state is written only along a transition:
     * `updateInFlight`, `enterStage` or a queue transition.
     */
    update(
      runId: string,
      input: Omit<UpdateRunInput, 'state'>,
    ): ResultAsync<void, FactoryRunsError> {
      const changes = changesFor(input);
      if (!changes) return okAsync(undefined);
      return ResultAsync.fromPromise(
        db.update(factoryRuns).set(changes).where(eq(factoryRuns.id, runId)),
        storage,
      ).map(() => undefined);
    },

    /**
     * Move a run into its review or merge step: only from a state in which it
     * has a pull request and a flow driving it (`STAGE_TRANSITIONS`), a
     * compare-and-set. Resolves whether it moved; false for a run that was
     * stopped, parked or never opened a pull request.
     *
     * A `queued` run with a pull request may enter too: it was reopened, or
     * admitted again, with its journal, so the flow resumes at this step and no
     * earlier one wrote its state.
     */
    enterStage(
      runId: string,
      stage: FactoryRunStage,
      input: Omit<UpdateRunInput, 'state'> = {},
    ): ResultAsync<boolean, FactoryRunsError> {
      const { from, to } = STAGE_TRANSITIONS[stage];
      const changes = changesFor({ ...input, state: to })!;
      return updateFrom(runId, changes, from)
        .andThen((moved) =>
          moved ? okAsync(true) : updateFrom(runId, changes, ['queued'], { withPr: true }),
        )
        .andThen((moved) => afterStateWrite(runId, { state: to }, moved));
    },

    /**
     * Update a run unless it is already terminal (stopped, merged, failed), so
     * a flow still finishing cannot revive a run someone stopped. A new state
     * is written only from the stored states `FLOW_TRANSITIONS` allows, a
     * compare-and-set. Resolves whether the run was still live; a live run
     * whose state does not lead to the new one changes nothing and fails with
     * `illegal-transition`.
     */
    updateInFlight(runId: string, input: UpdateRunInput): ResultAsync<boolean, FactoryRunsError> {
      const changes = changesFor(input);
      if (!changes) return okAsync(true);
      const to = input.state;
      if (to === undefined) return writeLiveRun(runId, changes);
      return writeAlongFlow(runId, to, changes).andThen((moved) =>
        moved ? afterStateWrite(runId, input, true) : refusedFlowWrite(runId, to),
      );
    },

    /**
     * Say (or stop saying) that a run in flight waits for its runner to resume
     * its step's thread (`runner-interrupted`). Its state and step do not
     * change. A compare-and-set: said only on a run in flight with no other
     * reason, cleared only while it is this reason. Resolves whether it wrote.
     */
    noteRunnerWait(runId: string, waiting: boolean): ResultAsync<boolean, FactoryRunsError> {
      const where = waiting
        ? and(
            eq(factoryRuns.id, runId),
            inArray(factoryRuns.state, [...IN_FLIGHT_STATES]),
            isNull(factoryRuns.failureReason),
          )
        : and(eq(factoryRuns.id, runId), eq(factoryRuns.failureReason, RUNNER_INTERRUPTED_WAIT));
      return ResultAsync.fromPromise(
        db
          .update(factoryRuns)
          .set({ failureReason: waiting ? RUNNER_INTERRUPTED_WAIT : null })
          .where(where)
          .returning({ id: factoryRuns.id, factoryId: factoryRuns.factoryId }),
        storage,
      ).map((rows) => {
        if (rows.length > 0)
          noticeFactoryChange({ factoryId: rows[0].factoryId, runId, kind: 'run' });
        return rows.length > 0;
      });
    },

    /**
     * Say (`wait.resetsAt`: the reset, or null when unknown) or stop saying
     * (null) that a run in flight waits for its member's account usage
     * limit to lift (openspec factory-account-limit-pause, D5). Its state and
     * step do not change. A compare-and-set: said only on a run in flight with
     * no other reason (or an older limit), cleared only while it is this
     * reason. Resolves whether it wrote.
     */
    noteAccountLimitWait(
      runId: string,
      wait: { resetsAt: string | null } | null,
    ): ResultAsync<boolean, FactoryRunsError> {
      const isLimit = like(factoryRuns.failureReason, `${ACCOUNT_LIMIT_WAIT}%`);
      const where = wait
        ? and(
            eq(factoryRuns.id, runId),
            inArray(factoryRuns.state, [...IN_FLIGHT_STATES]),
            or(isNull(factoryRuns.failureReason), isLimit),
          )
        : and(eq(factoryRuns.id, runId), isLimit);
      return ResultAsync.fromPromise(
        db
          .update(factoryRuns)
          .set({
            failureReason: wait ? encodeFactoryRunReason(accountLimitReason(wait.resetsAt)) : null,
          })
          .where(where)
          .returning({ id: factoryRuns.id, factoryId: factoryRuns.factoryId }),
        storage,
      ).map((rows) => {
        if (rows.length > 0)
          noticeFactoryChange({ factoryId: rows[0].factoryId, runId, kind: 'run' });
        return rows.length > 0;
      });
    },

    ...parkedOperations(),

    ...specOperations(),

    /**
     * Record (or, with null, remove) a member's statement that the run is a
     * lint cleanup. Refused for a run that ended: nothing would read it.
     * Resolves whether it was written.
     */
    setRiskWaiver(
      runId: string,
      waiver: FactoryRiskWaiver | null,
    ): ResultAsync<boolean, FactoryRunsError> {
      return writeLiveRun(runId, { riskWaiver: waiver ? JSON.stringify(waiver) : null });
    },

    /**
     * Record the kind of change a member set on the run. Refused for a run
     * that ended or is merging (its proof was already read). Resolves whether
     * it was written.
     */
    setChangeKind(
      runId: string,
      word: FactoryMemberChangeKind,
    ): ResultAsync<boolean, FactoryRunsError> {
      return writeLiveRun(runId, { changeKind: JSON.stringify(word) }, ['merging']);
    },

    /**
     * A member agreed there is nothing more to do: a `no_change` or `stopped`
     * run becomes `done` (`FACTORY_RUN_MARK_DONE_STATES`). A compare-and-set
     * on the stored state; resolves whether it was still in one of them.
     */
    markDone(runId: string): ResultAsync<boolean, FactoryRunsError> {
      return ResultAsync.fromPromise(
        db
          .update(factoryRuns)
          .set({ state: 'done', waitReason: null })
          .where(
            and(
              eq(factoryRuns.id, runId),
              inArray(factoryRuns.state, [...FACTORY_RUN_MARK_DONE_STATES]),
            ),
          )
          .returning({ id: factoryRuns.id, factoryId: factoryRuns.factoryId }),
        storage,
      ).map((rows) => {
        if (rows.length > 0)
          noticeFactoryChange({ factoryId: rows[0].factoryId, runId, kind: 'run' });
        return rows.length > 0;
      });
    },

    ...mergeApprovalOperations(),

    /**
     * Put the run on base branch `to` in place of `from` (a compare-and-set on
     * the stored base): its base went missing from GitHub and it follows the
     * factory's setting (`followsFactoryBase`). Resolves whether it was written.
     */
    replaceBase(runId: string, from: string, to: string): ResultAsync<boolean, FactoryRunsError> {
      return ResultAsync.fromPromise(
        db
          .update(factoryRuns)
          .set({ baseBranch: to })
          .where(and(eq(factoryRuns.id, runId), eq(factoryRuns.baseBranch, from)))
          .returning({ id: factoryRuns.id, factoryId: factoryRuns.factoryId }),
        storage,
      ).map((rows) => {
        if (rows.length > 0)
          noticeFactoryChange({ factoryId: rows[0].factoryId, runId, kind: 'run' });
        return rows.length > 0;
      });
    },

    /** Drop a run that never started (its launch failed before any agent ran). */
    remove(runId: string): ResultAsync<void, FactoryRunsError> {
      return ResultAsync.fromPromise(
        db.delete(factoryRuns).where(eq(factoryRuns.id, runId)),
        storage,
      ).map(() => undefined);
    },

    /** Terminal-mark several runs at once (e.g. when a factory is disabled). */
    stopMany(runIds: string[]): ResultAsync<void, FactoryRunsError> {
      if (runIds.length === 0) return okAsync(undefined);
      return ResultAsync.fromPromise(
        db
          .update(factoryRuns)
          .set({ state: 'stopped', completedAt: new Date().toISOString() })
          .where(inArray(factoryRuns.id, runIds))
          .returning({ id: factoryRuns.id, factoryId: factoryRuns.factoryId }),
        storage,
      ).andThen((rows) => {
        for (const row of rows)
          noticeFactoryChange({ factoryId: row.factoryId, runId: row.id, kind: 'run' });
        return ResultAsync.combine(runIds.map((id) => recordRunCost(id))).map(() => undefined);
      });
    },
  };
}

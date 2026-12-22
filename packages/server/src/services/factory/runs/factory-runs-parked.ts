/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: application
 *
 * The factory runs repository's writes of parked runs (split out of
 * `factory-runs.ts`): closing, recording on and reopening a failed or parked
 * run, each a compare-and-set from the parked states.
 */
import { FACTORY_RUN_REASON_TEXT } from '@funny/shared/contracts/factory';
import { eq } from 'drizzle-orm';
import { okAsync, ResultAsync } from 'neverthrow';

import { db } from '../../../db/index.js';
import { workflowNodeExecutions } from '../../../db/schema.js';
import {
  storage,
  RETRYABLE_STATES,
  REOPEN_STATES,
  changesFor,
  REOPENED_STEP,
  type FactoryRunsError,
  type FactoryRunView,
  type FactoryRunState,
  type RegressionProofRecord,
} from './factory-runs-model.js';
import {
  updateFromParked,
  moveRun,
  NO_FREE_SLOT,
  withFreeSlot,
  headOfQueue,
  afterStateWrite,
} from './factory-runs-writes.js';

/** The repository's writes of parked (failed, or waiting for the member) runs. */
export function parkedOperations() {
  return {
    /**
     * Close a parked run (failed, or waiting for the member) whose pull request
     * was merged or closed outside the factory: only from those states (a
     * compare-and-set), so a run retried meanwhile is left alone. Resolves
     * whether it closed.
     */
    closeParked(
      runId: string,
      outcome: 'merged' | 'closed',
    ): ResultAsync<boolean, FactoryRunsError> {
      const state: FactoryRunState = outcome === 'merged' ? 'merged' : 'stopped';
      const changes = changesFor(
        outcome === 'merged'
          ? { state, currentStep: null, failureReason: null }
          : { state, failureReason: FACTORY_RUN_REASON_TEXT['pr-closed'] },
      )!;
      return updateFromParked(runId, changes).andThen((closed) =>
        afterStateWrite(runId, { state }, closed),
      );
    },

    /**
     * Record the pull request found on a parked run's branch (its flow had no
     * `create_pr` step), only while it is still parked: a compare-and-set.
     */
    recordParkedPr(runId: string, prUrl: string): ResultAsync<boolean, FactoryRunsError> {
      return updateFromParked(runId, { prUrl });
    },

    /** Why a parked run waits now. Only while it is parked. */
    recordParkedReason(
      runId: string,
      failureReason: string,
    ): ResultAsync<boolean, FactoryRunsError> {
      return updateFromParked(runId, { failureReason });
    },

    /**
     * The proof of a parked run's new head (re-proved while it waits on
     * auto-merge), and why it cannot merge, or null. Only while it is parked.
     */
    recordParkedProof(
      runId: string,
      proof: RegressionProofRecord,
      failureReason: string | null,
    ): ResultAsync<boolean, FactoryRunsError> {
      return updateFromParked(runId, { regressionProof: JSON.stringify(proof), failureReason });
    },

    /**
     * Put a failed or parked run back in flight (`queued`) with `threadIds` as
     * the steps to replay — a retry or a take-over — when its factory has a
     * free slot (`withFreeSlot`): `reopened`. Without a free slot it goes to
     * the head of the queue instead (`queued`: `requested` with the wait
     * reason `no-free-slot`, the same steps to replay), and the watcher admits
     * it when a slot frees. `not-reopenable` when it was not failed nor
     * parked. The unique index refuses it while another run of the issue is
     * in flight (a storage error).
     *
     * The run's journal is cleared: the reopened attempt replays `threadIds`
     * by call order (the steps the retry or take-over chose), then journals
     * its own executions for a resume after a restart. With `keepJournal` it
     * is kept instead, and the attempt resumes like a run after a restart:
     * the steps that succeeded are not run again, and the one that failed is
     * (a retry of CI that could not run, on the same commit).
     *
     * A stopped run is reopened only with `retry` (a member's Retry): a
     * take-over, a comment, an approval or CI never undoes a Stop.
     */
    reopen(
      run: Pick<FactoryRunView, 'id' | 'factoryId'>,
      threadIds: string[],
      {
        keepJournal = false,
        anySlot = false,
        retry = false,
      }: {
        keepJournal?: boolean;
        /** A member's Retry: the run may also be reopened from `stopped`. */
        retry?: boolean;
        /**
         * Go back in flight without waiting for a free slot: a run approved on
         * its held commit has only its merge left (the merge lane orders it),
         * so it takes no implementer's place in the queue.
         */
        anySlot?: boolean;
      } = {},
    ): ResultAsync<'reopened' | 'queued' | 'not-reopenable', FactoryRunsError> {
      const from = retry ? RETRYABLE_STATES : REOPEN_STATES;
      const reopening = {
        // Marks a run with a history: a flow that cannot start again fails it, never drops it.
        currentStep: REOPENED_STEP,
        completedAt: null,
        launchStartedAt: null,
        threadIds: JSON.stringify(threadIds),
        failureReason: null,
      };
      const clearJournal = async () => {
        if (keepJournal) return;
        await db.delete(workflowNodeExecutions).where(eq(workflowNodeExecutions.runId, run.id));
      };
      if (anySlot) {
        // Back on its pull request, not `queued`: the merge it resumes at is
        // entered only from a state with a pull request (`STAGE_TRANSITIONS`),
        // and from `queued` the flow was refused and resumed again, forever.
        return (
          updateFromParked(run.id, { state: 'pr_open', ...reopening }, from)
            // Its threads leave the member's Review stage, like any other state write.
            .andThen((reopened) => afterStateWrite(run.id, { state: 'pr_open' }, reopened))
            .andThen((reopened) =>
              reopened
                ? ResultAsync.fromPromise(clearJournal(), storage).map(() => 'reopened' as const)
                : okAsync('not-reopenable' as const),
            )
        );
      }
      return withFreeSlot(run.factoryId, async () => {
        const reopened = await updateFromParked(run.id, { state: 'queued', ...reopening }, from);
        if (reopened.isErr()) throw new Error(reopened.error.message);
        if (!reopened.value) return 'not-reopenable' as const;
        await clearJournal();
        return 'reopened' as const;
      }).andThen((outcome) =>
        outcome !== NO_FREE_SLOT
          ? okAsync(outcome)
          : ResultAsync.fromPromise(headOfQueue(run.factoryId), storage)
              .andThen((queueOrder) =>
                moveRun(run.id, retry ? 'retryQueued' : 'reopenQueued', {
                  ...reopening,
                  admittedAt: null,
                  queueOrder,
                  waitReason: JSON.stringify({ kind: 'no-free-slot', blockers: [] }),
                }),
              )
              .andThen((moved) =>
                moved
                  ? ResultAsync.fromPromise(clearJournal(), storage).map(() => 'queued' as const)
                  : okAsync('not-reopenable' as const),
              ),
      );
    },
  };
}

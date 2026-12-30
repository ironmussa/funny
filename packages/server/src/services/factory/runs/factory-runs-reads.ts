/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: application
 *
 * The factory runs repository's reads (split out of `factory-runs.ts`).
 */
import { and, desc, eq, gte, inArray, isNotNull, like, notInArray, or, sql } from 'drizzle-orm';
import { okAsync, ResultAsync } from 'neverthrow';

import { db } from '../../../db/index.js';
import { factoryRuns, factorySettings, threads } from '../../../db/schema.js';
import {
  storage,
  toView,
  TERMINAL_STATES,
  PARKED_STATES,
  HELD_STATES,
  WAITING_STATES,
  UNMERGED_END_STATES,
  REOPEN_STATES,
  FAILED_RUN_WINDOW_MS,
  awaitsPullRequest,
  NO_ISSUE,
  type FactoryRunsError,
  type FactoryRunState,
  type FactoryRunView,
} from './factory-runs-model.js';
import { withStepTimings } from './factory-step-timings.js';

/** An issue's newest run, with what says where it is. */
type IssueRunRow = Pick<FactoryRunView, 'state' | 'failureReason' | 'prUrl'> & {
  projectId: string;
  issueNumber: number;
};

/** Runs holding a concurrency slot: non-terminal, not parked for a person nor on hold. */
export const inFlight = (factoryId: string): ResultAsync<FactoryRunView[], FactoryRunsError> =>
  ResultAsync.fromPromise(
    db
      .select()
      .from(factoryRuns)
      .where(
        and(
          eq(factoryRuns.factoryId, factoryId),
          notInArray(factoryRuns.state, [
            ...TERMINAL_STATES,
            ...PARKED_STATES,
            ...HELD_STATES,
            ...WAITING_STATES,
          ]),
        ),
      ),
    storage,
  ).map((rows) => rows.map(toView));

/**
 * Stopped or on-hold runs with a pull request whose threads still have a
 * worktree on disk (openspec worktree-setup-queue, D11): the ones a merge
 * outside the factory may have left behind. At most `limit`, newest first.
 */
function endedWithWorktrees(
  factoryId: string,
  limit: number,
): ResultAsync<FactoryRunView[], FactoryRunsError> {
  return ResultAsync.fromPromise(
    (async () => {
      const rows = await db
        .select()
        .from(factoryRuns)
        .where(
          and(
            eq(factoryRuns.factoryId, factoryId),
            inArray(factoryRuns.state, ['stopped', 'on_hold']),
            isNotNull(factoryRuns.prUrl),
          ),
        )
        .orderBy(desc(factoryRuns.startedAt));
      const runs = rows.map(toView);
      const ids = [...new Set(runs.flatMap((run) => run.threadIds))];
      if (ids.length === 0) return [];
      const withWorktree = new Set(
        (
          await db
            .select({ id: threads.id })
            .from(threads)
            .where(and(inArray(threads.id, ids), isNotNull(threads.worktreePath)))
        ).map((row) => row.id),
      );
      return runs.filter((run) => run.threadIds.some((id) => withWorktree.has(id))).slice(0, limit);
    })(),
    storage,
  );
}

/**
 * The newest run of each of these issues in `userId`'s factories, in any
 * state. An issue with no run is not in the answer.
 */
function latestOfIssues(
  userId: string,
  projectIds: readonly string[],
  issueNumbers: readonly number[],
): ResultAsync<IssueRunRow[], FactoryRunsError> {
  if (projectIds.length === 0 || issueNumbers.length === 0) return okAsync([]);
  return ResultAsync.fromPromise(
    db
      .select({
        projectId: factorySettings.projectId,
        issueNumber: factoryRuns.issueNumber,
        state: factoryRuns.state,
        failureReason: factoryRuns.failureReason,
        prUrl: factoryRuns.prUrl,
      })
      .from(factoryRuns)
      .innerJoin(factorySettings, eq(factorySettings.id, factoryRuns.factoryId))
      .where(
        and(
          eq(factorySettings.userId, userId),
          inArray(factorySettings.projectId, [...projectIds]),
          inArray(factoryRuns.issueNumber, [...issueNumbers]),
        ),
      )
      .orderBy(desc(factoryRuns.startedAt)),
    storage,
  ).map((rows) => {
    const newest = new Map<string, IssueRunRow>();
    for (const row of rows) {
      const key = `${row.projectId}#${row.issueNumber}`;
      if (newest.has(key)) continue;
      // SAFETY: factory_runs.state only holds FactoryRunState values (as `toView` reads it).
      const state = row.state as FactoryRunState;
      newest.set(key, { ...row, state });
    }
    return [...newest.values()];
  });
}

/** The repository's reads of runs: lists, lookups and counts. */
export function runReadOperations() {
  return {
    /** Runs for a factory, newest first. */
    list(factoryId: string): ResultAsync<FactoryRunView[], FactoryRunsError> {
      return ResultAsync.fromPromise(
        db
          .select()
          .from(factoryRuns)
          .where(eq(factoryRuns.factoryId, factoryId))
          .orderBy(desc(factoryRuns.startedAt)),
        storage,
      )
        .map((rows) => rows.map(toView))
        .andThen((runs) => withStepTimings(runs, storage));
    },

    /**
     * The factory's runs that have not ended (queued, in flight, parked or on
     * hold), filtered in SQL: a watcher tick that acts only on open runs must
     * not read every run the factory ever had.
     */
    listOpen(factoryId: string): ResultAsync<FactoryRunView[], FactoryRunsError> {
      return ResultAsync.fromPromise(
        db
          .select()
          .from(factoryRuns)
          .where(
            and(
              eq(factoryRuns.factoryId, factoryId),
              notInArray(factoryRuns.state, [...TERMINAL_STATES]),
            ),
          )
          .orderBy(desc(factoryRuns.startedAt)),
        storage,
      ).map((rows) => rows.map(toView));
    },

    /**
     * The runs of every factory `userId` owns that the thread lists show on
     * their threads: not ended (in flight, or parked waiting for the member),
     * or ended without a merge (failed, stopped, no change) within
     * `FAILED_RUN_WINDOW_MS`. A thread shows busy while its run works outside
     * the agent (CI, merge), the error icon once it failed, and that it ended
     * when it was stopped: its agent's own "completed" would read as done.
     * Queued (`requested`) runs have no thread yet; they are returned once
     * admitted, so a thread can say its issue was sent again.
     */
    activeForOwner(
      userId: string,
      now: number = Date.now(),
    ): ResultAsync<FactoryRunView[], FactoryRunsError> {
      const failedSince = new Date(now - FAILED_RUN_WINDOW_MS).toISOString();
      return ResultAsync.fromPromise(
        db
          .select({ run: factoryRuns })
          .from(factoryRuns)
          .innerJoin(factorySettings, eq(factorySettings.id, factoryRuns.factoryId))
          .where(
            and(
              eq(factorySettings.userId, userId),
              or(
                notInArray(factoryRuns.state, [...TERMINAL_STATES, ...WAITING_STATES]),
                and(
                  inArray(factoryRuns.state, [...UNMERGED_END_STATES]),
                  gte(factoryRuns.completedAt, failedSince),
                ),
              ),
            ),
          ),
        storage,
      ).map((rows) => rows.map(({ run }) => toView(run)));
    },

    /**
     * What the factory view lists: every run of `userId`'s factories that has
     * not ended (queued, in flight, or waiting for the member), or ended (merged,
     * failed, stopped) within `FAILED_RUN_WINDOW_MS`, with the project its
     * factory belongs to.
     */
    queueForOwner(
      userId: string,
      now: number = Date.now(),
    ): ResultAsync<Array<FactoryRunView & { projectId: string }>, FactoryRunsError> {
      const endedSince = new Date(now - FAILED_RUN_WINDOW_MS).toISOString();
      return ResultAsync.fromPromise(
        db
          .select({ run: factoryRuns, projectId: factorySettings.projectId })
          .from(factoryRuns)
          .innerJoin(factorySettings, eq(factorySettings.id, factoryRuns.factoryId))
          .where(
            and(
              eq(factorySettings.userId, userId),
              or(
                notInArray(factoryRuns.state, [...TERMINAL_STATES]),
                gte(factoryRuns.completedAt, endedSince),
              ),
            ),
          )
          .orderBy(desc(factoryRuns.startedAt)),
        storage,
      )
        .map((rows) => rows.map(({ run, projectId }) => ({ ...toView(run), projectId })))
        .andThen((runs) => withStepTimings(runs, storage));
    },

    /** The non-terminal run for an issue, if any — the admission dedup check. */
    activeByIssue(
      factoryId: string,
      issueNumber: number,
    ): ResultAsync<FactoryRunView | null, FactoryRunsError> {
      return ResultAsync.fromPromise(
        db
          .select()
          .from(factoryRuns)
          .where(
            and(
              eq(factoryRuns.factoryId, factoryId),
              eq(factoryRuns.issueNumber, issueNumber),
              notInArray(factoryRuns.state, [...TERMINAL_STATES]),
            ),
          ),
        storage,
      ).map((rows) => (rows[0] ? toView(rows[0]) : null));
    },

    /**
     * Whether a run of the issue already settled it: it merged (the issue may
     * keep its label and stay open for a moment after the merge), or it ended
     * with no change (the agent would only say the same). The label does not
     * admit it again; a person sends or retries it.
     */
    settledByEarlierRun(
      factoryId: string,
      issueNumber: number,
    ): ResultAsync<boolean, FactoryRunsError> {
      return ResultAsync.fromPromise(
        db
          .select({ id: factoryRuns.id })
          .from(factoryRuns)
          .where(
            and(
              eq(factoryRuns.factoryId, factoryId),
              eq(factoryRuns.issueNumber, issueNumber),
              inArray(factoryRuns.state, ['merged', 'no_change']),
            ),
          )
          .limit(1),
        storage,
      ).map((rows) => rows.length > 0);
    },

    /**
     * When the issue's latest run was stopped, if it was: the label does not
     * queue the issue again until a person changes it after that (puts the
     * label back), since a listing read before the stop took the label off
     * still shows it.
     */
    lastStoppedAt(
      factoryId: string,
      issueNumber: number,
    ): ResultAsync<string | null, FactoryRunsError> {
      return ResultAsync.fromPromise(
        db
          .select({ state: factoryRuns.state, completedAt: factoryRuns.completedAt })
          .from(factoryRuns)
          .where(
            and(eq(factoryRuns.factoryId, factoryId), eq(factoryRuns.issueNumber, issueNumber)),
          )
          .orderBy(desc(factoryRuns.startedAt))
          .limit(1),
        storage,
      ).map(([latest]) => (latest?.state === 'stopped' ? (latest.completedAt ?? null) : null));
    },

    latestOfIssues,

    /** How many times an issue's run has failed — the retry cap. */
    failedCount(factoryId: string, issueNumber: number): ResultAsync<number, FactoryRunsError> {
      return ResultAsync.fromPromise(
        db
          .select({ id: factoryRuns.id })
          .from(factoryRuns)
          .where(
            and(
              eq(factoryRuns.factoryId, factoryId),
              eq(factoryRuns.issueNumber, issueNumber),
              eq(factoryRuns.state, 'failed'),
            ),
          ),
        storage,
      ).map((rows) => rows.length);
    },

    /** The parked runs of a factory that may still close by their pull request (`awaitsPullRequest`). */
    endedWithWorktrees,

    awaitingPullRequest(factoryId: string): ResultAsync<FactoryRunView[], FactoryRunsError> {
      return ResultAsync.fromPromise(
        db
          .select()
          .from(factoryRuns)
          .where(and(eq(factoryRuns.factoryId, factoryId), awaitsPullRequest())),
        storage,
      ).map((rows) => rows.map(toView));
    },

    /**
     * The runs of every factory merged since `since` whose pull request is in
     * `repo` (`owner/name`), newest first, with their enabler: what a broken
     * base branch may be traced to.
     */
    mergedSince(
      repo: string,
      since: string,
    ): ResultAsync<Array<FactoryRunView & { userId: string }>, FactoryRunsError> {
      const pulls = `https://github.com/${repo.toLowerCase()}/pull/`;
      return ResultAsync.fromPromise(
        db
          .select({ run: factoryRuns, userId: factorySettings.userId })
          .from(factoryRuns)
          .innerJoin(factorySettings, eq(factorySettings.id, factoryRuns.factoryId))
          .where(
            and(
              eq(factoryRuns.state, 'merged'),
              gte(factoryRuns.completedAt, since),
              // The repository is known in lowercase; GitHub's URL keeps its own case.
              // Compared as text, not with LIKE: `_` in a name would match any character.
              sql`substr(lower(${factoryRuns.prUrl}), 1, ${pulls.length}) = ${pulls}`,
            ),
          )
          .orderBy(desc(factoryRuns.completedAt)),
        storage,
      ).map((rows) => rows.map(({ run, userId }) => ({ ...toView(run), userId })));
    },

    /**
     * The runs parked for a person with their pull request open: the ones
     * waiting for a member's approval of a high-risk pull request among them
     * (`busyPathsOf` tells them apart by their reason).
     */
    parkedWithPullRequest(factoryId: string): ResultAsync<FactoryRunView[], FactoryRunsError> {
      return ResultAsync.fromPromise(
        db
          .select()
          .from(factoryRuns)
          .where(
            and(
              eq(factoryRuns.factoryId, factoryId),
              eq(factoryRuns.state, 'waiting_human'),
              isNotNull(factoryRuns.prUrl),
            ),
          ),
        storage,
      ).map((rows) => rows.map(toView));
    },

    /** The issue number of each run of `runIds` that exists (null: a run without an issue). */
    issueNumbers(
      runIds: readonly string[],
    ): ResultAsync<Map<string, number | null>, FactoryRunsError> {
      if (runIds.length === 0) return ResultAsync.fromSafePromise(Promise.resolve(new Map()));
      return ResultAsync.fromPromise(
        db
          .select({ id: factoryRuns.id, issueNumber: factoryRuns.issueNumber })
          .from(factoryRuns)
          .where(inArray(factoryRuns.id, [...runIds])),
        storage,
      ).map(
        (rows) =>
          new Map(
            rows.map((row) => [row.id, row.issueNumber === NO_ISSUE ? null : row.issueNumber]),
          ),
      );
    },

    /** One run by its id, or null. */
    get(runId: string): ResultAsync<FactoryRunView | null, FactoryRunsError> {
      return ResultAsync.fromPromise(
        db.select().from(factoryRuns).where(eq(factoryRuns.id, runId)),
        storage,
      ).map((rows) => (rows[0] ? toView(rows[0]) : null));
    },

    /**
     * The parked or failed runs a thread belongs to (a member following up on
     * it). Not a stopped run: a member stopped it, and writing in its thread
     * works there by hand; only an explicit retry takes it up again.
     */
    reopenableByThread(threadId: string): ResultAsync<FactoryRunView[], FactoryRunsError> {
      return ResultAsync.fromPromise(
        db
          .select()
          .from(factoryRuns)
          .where(
            and(
              inArray(factoryRuns.state, REOPEN_STATES),
              // Narrowed in SQL (thread_ids is a JSON array); the exact match is below.
              like(factoryRuns.threadIds, `%${JSON.stringify(threadId)}%`),
            ),
          ),
        storage,
      ).map((rows) => rows.map(toView).filter((run) => run.threadIds.includes(threadId)));
    },

    byImplementingThread,
  };
}

/**
 * The run whose implementing agent's threads (`threadIds`) include
 * `threadId`, in any state, or null. Never a role thread's run (triage,
 * review and the other roles are not in `threadIds`).
 */
function byImplementingThread(
  threadId: string,
): ResultAsync<FactoryRunView | null, FactoryRunsError> {
  return ResultAsync.fromPromise(
    db
      .select()
      .from(factoryRuns)
      // Narrowed in SQL (thread_ids is a JSON array); the exact match is below.
      .where(like(factoryRuns.threadIds, `%${JSON.stringify(threadId)}%`)),
    storage,
  ).map(
    (rows) =>
      rows
        .map(toView)
        .filter((run) => run.threadIds.includes(threadId))
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0] ?? null,
  );
}

/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * A provider account's usage limit that pauses its member's factories (openspec
 * factory-account-limit-pause, D3). One row per member and provider while the
 * limit lasts; a lifted pause is deleted. The only writer of
 * `factory_account_pauses`: every write is a compare-and-set on the stored
 * state (docs/architecture/state-machines.md), so two server processes cannot
 * both start a probe or both lift.
 *
 * | From                 | Event                          | To                   |
 * |----------------------|--------------------------------|----------------------|
 * | (none)               | limit seen                     | `paused`             |
 * | `paused`/`probing`   | limit seen, later reset        | same, later reset    |
 * | `paused`             | reset passed, a run waits      | `probing`            |
 * | `probing`            | the probe hit the limit        | `paused`, new reset  |
 * | `probing`            | the probe left its wait        | `paused`             |
 * | `probing`            | the probe ran past the window  | lifted               |
 * | `paused`/`probing`   | Resume now                     | lifted               |
 */

import { errorMessage } from '@funny/shared/errors';
import { and, eq, inArray, isNull, lt, or, type SQL } from 'drizzle-orm';
import { ResultAsync } from 'neverthrow';

import { db } from '../../../db/index.js';
import { factoryAccountPauses } from '../../../db/schema.js';

export type AccountPauseState = 'paused' | 'probing';

/** Each transition and the states it may start from (`lifted` deletes the row). */
const ACCOUNT_PAUSE_TRANSITIONS = {
  extend: { from: ['paused', 'probing'], to: null },
  startProbe: { from: ['paused'], to: 'probing' },
  probeHitLimit: { from: ['probing'], to: 'paused' },
  probeLost: { from: ['probing'], to: 'paused' },
  probePassed: { from: ['probing'], to: 'lifted' },
  resume: { from: ['paused', 'probing'], to: 'lifted' },
} as const satisfies Record<
  string,
  { from: readonly AccountPauseState[]; to: AccountPauseState | 'lifted' | null }
>;

/** Whose limit: the member whose provider login the factory's agents use. */
export interface AccountKey {
  userId: string;
  provider: string;
}

/** What the provider said about the limit, as far as it said. */
export interface AccountLimitSeen {
  /** ISO 8601, or null when the provider gave no reset time. */
  resetsAt: string | null;
  window: string | null;
}

export interface AccountPause extends AccountKey, AccountLimitSeen {
  state: AccountPauseState;
  probeRunId: string | null;
  probeStartedAt: string | null;
  openedAt: string;
  updatedAt: string;
}

export type AccountPausesError = { kind: 'storage'; message: string };

type Row = typeof factoryAccountPauses.$inferSelect;

const storage = (cause: unknown): AccountPausesError => ({
  kind: 'storage',
  message: errorMessage(cause),
});

const toPause = (row: Row): AccountPause => ({
  userId: row.userId,
  provider: row.provider,
  // SAFETY: only this module writes `state`, and only the two values above.
  state: row.state as AccountPauseState,
  resetsAt: row.resetsAt ?? null,
  window: row.window ?? null,
  probeRunId: row.probeRunId ?? null,
  probeStartedAt: row.probeStartedAt ?? null,
  openedAt: row.openedAt,
  updatedAt: row.updatedAt,
});

export function createAccountPausesRepository(
  deps: { now: () => Date } = { now: () => new Date() },
) {
  const t = factoryAccountPauses;
  const keyIs = (key: AccountKey) => and(eq(t.userId, key.userId), eq(t.provider, key.provider));
  const from = (transition: keyof typeof ACCOUNT_PAUSE_TRANSITIONS) =>
    inArray(t.state, [...ACCOUNT_PAUSE_TRANSITIONS[transition].from]);
  const stamp = () => deps.now().toISOString();

  /** Update the pause from `transition`'s legal states (and `where`); whether it moved. */
  const move = (
    key: AccountKey,
    transition: keyof typeof ACCOUNT_PAUSE_TRANSITIONS,
    changes: Partial<Row>,
    where?: SQL,
  ): ResultAsync<boolean, AccountPausesError> =>
    ResultAsync.fromPromise(
      db
        .update(t)
        .set({ ...changes, updatedAt: stamp() })
        .where(and(keyIs(key), from(transition), where))
        .returning({ userId: t.userId }),
      storage,
    ).map((rows) => rows.length > 0);

  /** Delete the pause from `transition`'s legal states (and `where`); whether it lifted. */
  const lift = (
    key: AccountKey,
    transition: 'probePassed' | 'resume',
    where?: SQL,
  ): ResultAsync<boolean, AccountPausesError> =>
    ResultAsync.fromPromise(
      db
        .delete(t)
        .where(and(keyIs(key), from(transition), where))
        .returning({ userId: t.userId }),
      storage,
    ).map((rows) => rows.length > 0);

  const isProbe = (runId: string) => eq(t.probeRunId, runId);

  return {
    /** The account's open pause, or null. */
    active(key: AccountKey): ResultAsync<AccountPause | null, AccountPausesError> {
      return ResultAsync.fromPromise(db.select().from(t).where(keyIs(key)), storage).map((rows) =>
        rows[0] ? toPause(rows[0]) : null,
      );
    },

    /** Every open pause of a member (one per provider). */
    activeForUser(userId: string): ResultAsync<AccountPause[], AccountPausesError> {
      return ResultAsync.fromPromise(db.select().from(t).where(eq(t.userId, userId)), storage).map(
        (rows) => rows.map(toPause),
      );
    },

    /**
     * The limit was seen: open the pause, or extend an open one to a later
     * reset (never shorten it; an unknown reset keeps the known one). Either
     * way the pause's `updatedAt` is now, the last time the limit was seen.
     */
    noteLimit(
      key: AccountKey,
      seen: AccountLimitSeen,
    ): ResultAsync<'opened' | 'extended' | 'unchanged', AccountPausesError> {
      const now = stamp();
      const row: Row = {
        ...key,
        state: 'paused',
        resetsAt: seen.resetsAt,
        window: seen.window,
        probeRunId: null,
        probeStartedAt: null,
        openedAt: now,
        updatedAt: now,
      };
      return ResultAsync.fromPromise(
        db.insert(t).values(row).onConflictDoNothing().returning({ userId: t.userId }),
        storage,
      ).andThen((inserted) => {
        if (inserted.length > 0)
          return ResultAsync.fromSafePromise(Promise.resolve('opened' as const));
        if (seen.resetsAt === null) return move(key, 'extend', {}).map(() => 'unchanged' as const);
        return move(
          key,
          'extend',
          { resetsAt: seen.resetsAt, window: seen.window },
          or(isNull(t.resetsAt), lt(t.resetsAt, seen.resetsAt)),
        ).andThen((extended) =>
          extended
            ? ResultAsync.fromSafePromise(Promise.resolve('extended' as const))
            : move(key, 'extend', {}).map(() => 'unchanged' as const),
        );
      });
    },

    /** Wake `runId` to check the limit lifted: only one process wins it. */
    startProbe(key: AccountKey, runId: string): ResultAsync<boolean, AccountPausesError> {
      return move(key, 'startProbe', {
        state: 'probing',
        probeRunId: runId,
        probeStartedAt: stamp(),
      });
    },

    /** The probe ended on the limit again: paused until the new reset. */
    probeHitLimit(
      key: AccountKey,
      runId: string,
      seen: AccountLimitSeen,
    ): ResultAsync<boolean, AccountPausesError> {
      return move(
        key,
        'probeHitLimit',
        {
          state: 'paused',
          resetsAt: seen.resetsAt,
          window: seen.window,
          probeRunId: null,
          probeStartedAt: null,
        },
        isProbe(runId),
      );
    },

    /** The probe left its wait (stopped, ended): paused, to probe again. */
    probeLost(key: AccountKey, runId: string): ResultAsync<boolean, AccountPausesError> {
      return move(
        key,
        'probeLost',
        { state: 'paused', probeRunId: null, probeStartedAt: null },
        isProbe(runId),
      );
    },

    /** The probe ran past the probe window without the limit: lifted. */
    probePassed(key: AccountKey, runId: string): ResultAsync<boolean, AccountPausesError> {
      return lift(key, 'probePassed', isProbe(runId));
    },

    /** A member resumed it by hand: lifted from any state. */
    resume(key: AccountKey): ResultAsync<boolean, AccountPausesError> {
      return lift(key, 'resume');
    },
  };
}

export type AccountPausesRepository = ReturnType<typeof createAccountPausesRepository>;

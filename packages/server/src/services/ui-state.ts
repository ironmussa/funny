/**
 * A user's interface state that follows them between browsers (grid, sidebar,
 * appearance, panel sizes): one `user_ui_state` row per synced `localStorage`
 * key (`@funny/shared/contracts/ui-state`). Each key is written on its own, so
 * two browsers changing different keys never undo each other's change.
 */

import {
  MAX_UI_STATE_KEYS,
  type UiStateEntries,
  type UiStatePatchBody,
  isSyncedUiStateKey,
} from '@funny/shared/contracts/ui-state';
import { errorMessage } from '@funny/shared/errors';
import { and, eq, inArray } from 'drizzle-orm';
import { errAsync, ResultAsync } from 'neverthrow';

import { db, dbAll, dbRun, withDatabaseTransaction } from '../db/index.js';
import { userUiState } from '../db/schema.js';

export type UiStateError =
  | { type: 'storage'; message: string }
  | { type: 'too-many-keys'; message: string };

const storageError = (...args: Parameters<typeof errorMessage>): UiStateError => ({
  type: 'storage',
  message: errorMessage(...args),
});

async function readEntries(userId: string): Promise<UiStateEntries> {
  const rows = await dbAll<{ key: string; value: string }>(
    db
      .select({ key: userUiState.key, value: userUiState.value })
      .from(userUiState)
      .where(eq(userUiState.userId, userId)),
  );
  // A key dropped from the synced list since it was stored is not handed back.
  return Object.fromEntries(
    rows.filter((row) => isSyncedUiStateKey(row.key)).map((row) => [row.key, row.value]),
  );
}

/** The user's stored state; empty when they never synced any. */
export function getUiState(userId: string): ResultAsync<UiStateEntries, UiStateError> {
  return ResultAsync.fromPromise(readEntries(userId), storageError);
}

/** Writes `set` and removes `remove`, refusing a patch that leaves too many keys. */
export function patchUiState(
  userId: string,
  patch: Required<Pick<UiStatePatchBody, 'set' | 'remove'>>,
): ResultAsync<void, UiStateError> {
  const setKeys = Object.keys(patch.set);
  if (setKeys.length === 0 && patch.remove.length === 0) {
    return ResultAsync.fromSafePromise(Promise.resolve());
  }
  return ResultAsync.fromPromise(
    withDatabaseTransaction(async () => {
      if (setKeys.length > 0) {
        const stored = new Set(Object.keys(await readEntries(userId)));
        for (const key of patch.remove) stored.delete(key);
        for (const key of setKeys) stored.add(key);
        if (stored.size > MAX_UI_STATE_KEYS) return 'too-many-keys' as const;
      }
      if (patch.remove.length > 0) {
        await dbRun(
          db
            .delete(userUiState)
            .where(and(eq(userUiState.userId, userId), inArray(userUiState.key, patch.remove))),
        );
      }
      const now = new Date().toISOString();
      for (const key of setKeys) {
        const value = patch.set[key];
        await dbRun(
          db
            .insert(userUiState)
            .values({ userId, key, value, updatedAt: now })
            .onConflictDoUpdate({
              target: [userUiState.userId, userUiState.key],
              set: { value, updatedAt: now },
            }),
        );
      }
      return 'ok' as const;
    }),
    storageError,
  ).andThen((outcome) =>
    outcome === 'ok'
      ? ResultAsync.fromSafePromise(Promise.resolve())
      : errAsync<void, UiStateError>({
          type: 'too-many-keys',
          message: `At most ${MAX_UI_STATE_KEYS} interface keys may be stored`,
        }),
  );
}

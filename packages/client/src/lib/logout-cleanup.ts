import { PREFERENCE_KEYS } from '@funny/client-core';

import { LOG_LEVEL_STORAGE_KEY, LOG_NAMESPACE_STORAGE_PREFIX } from '@/lib/log-level-keys';
import { discardPendingPersistWrites } from '@/stores/throttled-json-storage';

/**
 * What survives a logout: preferences of the device, not of the account.
 * Everything else in storage may name the previous user's threads, projects,
 * routes, terminals or paths, so it is removed — including keys added later,
 * which count as user data until they are listed here.
 */
const KEPT_KEYS = new Set<string>([
  'theme', // next-themes
  PREFERENCE_KEYS.fontSize,
  PREFERENCE_KEYS.notificationsEnabled,
  PREFERENCE_KEYS.notificationSoundEnabled,
  // Cache of the profile's setup flag so a reload does not flash the setup
  // wizard (`main.tsx`); the next user's profile overwrites it.
  'funny:setupCompleted',
  LOG_LEVEL_STORAGE_KEY,
]);
const KEPT_PREFIXES = [LOG_NAMESPACE_STORAGE_PREFIX];

function isKept(key: string): boolean {
  return KEPT_KEYS.has(key) || KEPT_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/** Remove every stored key except the device preferences above. */
export function clearUserClientState(storage: Storage): void {
  // A throttled store write still pending would put the user's state back.
  discardPendingPersistWrites();
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key !== null && !isKept(key)) keys.push(key);
  }
  for (const key of keys) storage.removeItem(key);
}

/** Whose account the stored state above belongs to. */
const STATE_OWNER_KEY = 'funny:state-owner';

/** Whether the stored state is of another account, whose session ended without a logout. */
export function holdsAnotherAccount(storage: Storage, userId: string): boolean {
  const owner = storage.getItem(STATE_OWNER_KEY);
  return owner !== null && owner !== userId;
}

/** From now on this browser's stored state is `userId`'s; another account's is removed first. */
export function claimClientState(storage: Storage, userId: string): void {
  if (holdsAnotherAccount(storage, userId)) clearUserClientState(storage);
  storage.setItem(STATE_OWNER_KEY, userId);
}

/**
 * Reload at the app root so no in-memory state (stores, drafts, data layer,
 * open terminals) outlives the session, and the URL no longer points at the
 * previous user's thread.
 */
export function reloadAfterLogout(): void {
  window.location.replace('/');
}

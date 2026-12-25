/**
 * The interface state that follows the user between browsers (grid, sidebar,
 * appearance, panel sizes; the keys are listed in
 * `@funny/shared/contracts/ui-state`).
 *
 * `localStorage` stays the fast copy every store reads at startup. This module
 * keeps it in step with the server:
 *
 * - **Hydration.** `public/ui-state-prefetch.js` asks for the stored state
 *   while the page parses. Its answer is written to `localStorage` (the server
 *   wins; a key only this browser has is uploaded) before the App module is
 *   loaded (`uiStateReady`), so the stores in it read the server's values. The
 *   few stores the entry module loads first are read again
 *   (`rereadStoredUIState`, `rereadExpandedProjects`; the appearance
 *   preferences follow the storage service's change events). An answer that
 *   arrives after the App module loaded, or after a login, reloads the page
 *   once when it changed anything.
 * - **Upload.** Every `SYNC_INTERVAL_MS` the synced keys are compared with
 *   what the server last confirmed and the difference is sent (each key on its
 *   own, so two browsers changing different keys never undo each other), and
 *   once more when the page is hidden or closed.
 * - **Logout** saves the last changes and stops first (`finishUiStateSync`): clearing the
 *   browser's storage must not remove the user's state on the server.
 * - **Hot updates** (development). Vite runs this module again in the same
 *   page. The new copy takes over from the running one (`takeOver`) and does
 *   not hydrate: the prefetched answer is as old as the page, and would undo
 *   what the user changed since.
 */

import { TRPC_PATH } from '@funny/api/path';
import { createEndpointPolicy } from '@funny/client-core';
import {
  isSyncedUiStateKey,
  MAX_UI_STATE_VALUE_LENGTH,
  type UiStateEntries,
  uiStateGetResponseBody,
} from '@funny/shared/contracts/ui-state';

import { uiStateApi } from '@/lib/api/ui-state';
import { createClientLogger } from '@/lib/client-logger';
import { metric } from '@/lib/telemetry';
import { clientComposition } from '@/platform/client-composition';

import { rereadExpandedProjects } from './project-store';
import { readInitialUIState, useUIStore } from './ui-store';

const log = createClientLogger('ui-state-sync');

const SYNC_INTERVAL_MS = 2_000;
/** Longest the App module waits for the stored state at startup. */
const BOOT_WAIT_MS = 1_500;
/** Ticks skipped after a failed upload (about a minute). */
const FAILURE_BACKOFF_TICKS = 30;
/** `fetch` refuses a keepalive body above 64 KiB. */
const KEEPALIVE_BODY_LIMIT = 60 * 1024;
/** A late answer reloads the page at most once in this window. */
const RELOAD_GUARD_MS = 60_000;
const RELOAD_GUARD_KEY = 'funny:ui-state:reloaded-at';

declare global {
  interface Window {
    /** Started by `public/ui-state-prefetch.js` while the page parses. */
    funnyUiStateRequest?: Promise<unknown>;
    /** The sync running in this page, for the copy a hot update puts in its place. */
    funnyUiStateSync?: RunningSync;
  }
}

interface RunningSync {
  /** What the server last confirmed; null before hydration and once stopped. */
  confirmed: () => UiStateEntries | null;
  stopped: () => boolean;
  stop: () => void;
}

export interface UiStatePatch {
  set: UiStateEntries;
  remove: string[];
}

/** The synced keys `storage` holds. */
export function readSyncedEntries(storage: Storage): UiStateEntries {
  const entries: UiStateEntries = {};
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key === null || !isSyncedUiStateKey(key)) continue;
    const value = storage.getItem(key);
    if (value !== null) entries[key] = value;
  }
  return entries;
}

/**
 * What changed from `confirmed` (the server's copy) to `current`, or null when
 * nothing did. A value too long for the server is left out: the server keeps
 * the last one it accepted.
 */
export function diffEntries(
  confirmed: UiStateEntries,
  current: UiStateEntries,
): UiStatePatch | null {
  const set: UiStateEntries = {};
  const remove: string[] = [];
  for (const [key, value] of Object.entries(current)) {
    if (confirmed[key] === value || value.length > MAX_UI_STATE_VALUE_LENGTH) continue;
    set[key] = value;
  }
  for (const key of Object.keys(confirmed)) {
    if (!Object.hasOwn(current, key)) remove.push(key);
  }
  return Object.keys(set).length === 0 && remove.length === 0 ? null : { set, remove };
}

/** The server's values this browser does not hold yet. */
export function hydrationWrites(local: UiStateEntries, server: UiStateEntries): UiStateEntries {
  return Object.fromEntries(
    Object.entries(server).filter(
      ([key, value]) => isSyncedUiStateKey(key) && local[key] !== value,
    ),
  );
}

/** The stored entries in a `uiState.get` response, or null for anything else. */
export function entriesFromResponse(
  body: Parameters<typeof uiStateGetResponseBody.safeParse>[0],
): UiStateEntries | null {
  const parsed = uiStateGetResponseBody.safeParse(body);
  return parsed.success ? parsed.data.result.data.entries : null;
}

const procedureUrl = (procedure: string) =>
  `${createEndpointPolicy(clientComposition.platform.transport.environment).apiBase}${TRPC_PATH}/uiState.${procedure}`;

/**
 * The same request `public/ui-state-prefetch.js` makes, for when it did not
 * run. A plain `fetch`: a 401 here only means "not signed in yet", and must not
 * reach the API client's unauthorized handler.
 */
function requestStoredState(): Promise<UiStateEntries | null> {
  return fetch(procedureUrl('get'), { credentials: 'same-origin' })
    .then((res) => (res.ok ? res.json() : null))
    .then(entriesFromResponse)
    .catch(() => null);
}

/**
 * Read the panes the UI store keeps in localStorage again: it read them when
 * the entry module loaded, possibly before the server's state was written.
 */
function rereadStoredUIState(): void {
  const stored = readInitialUIState();
  useUIStore.setState((state) => ({
    openPanels: { ...state.openPanels, right: stored.openPanels.right },
    reviewPaneWidth: stored.reviewPaneWidth,
    gridSelectedThreadId: stored.gridSelectedThreadId,
    timelineVisible: stored.timelineVisible,
    reviewSubTab: stored.reviewSubTab,
    reviewSubTabByPanel: stored.reviewSubTabByPanel,
  }));
}

let confirmed: UiStateEntries | null = null;
let stopped = false;
let inFlight = false;
let skipTicks = 0;
let timer: ReturnType<typeof setInterval> | null = null;
let bootSettled = false;
let ready: Promise<void> | null = null;

function reloadOnce(reason: string): void {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_GUARD_KEY) ?? 0);
    if (Date.now() - last < RELOAD_GUARD_MS) return;
    sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()));
  } catch {
    return;
  }
  log.info('reloading to apply the interface state from the server', { reason });
  window.location.reload();
}

/**
 * Write the server's state into this browser and start uploading. `late` is
 * set when stores outside the entry module may already have read the old
 * values: the page then reloads once if anything changed.
 */
function hydrate(
  server: UiStateEntries,
  late: boolean,
  whenAuthenticated: (callback: () => void) => void,
): void {
  if (stopped) return;
  const writes = hydrationWrites(readSyncedEntries(localStorage), server);
  const changed = Object.keys(writes).length;
  for (const [key, value] of Object.entries(writes)) {
    clientComposition.platform.storage.write(key, value);
  }
  metric('ui_state.hydrated', 1, {
    unit: '1',
    type: 'sum',
    attributes: { changed: changed > 0 ? 'true' : 'false', late: late ? 'true' : 'false' },
  });
  confirmed = { ...server };
  // Not before the session check: this browser may still hold the state of
  // another account, which must not be uploaded to this one.
  whenAuthenticated(startUploading);
  if (changed === 0) return;
  rereadStoredUIState();
  rereadExpandedProjects();
  if (late) reloadOnce(`${changed} keys changed after startup`);
}

/** Each key a patch changes, with what it does to it. */
export function patchedKeys(patch: UiStatePatch): { key: string; op: 'set' | 'remove' }[] {
  return [
    ...Object.keys(patch.set).map((key) => ({ key, op: 'set' as const })),
    ...patch.remove.map((key) => ({ key, op: 'remove' as const })),
  ];
}

/**
 * Count each key an upload changes. Uploads run every few seconds at times, so
 * some synced key changes without the user doing anything: this names it. The
 * keys are a fixed list plus `dockview.*`, a bounded set.
 */
function recordPatchedKeys(patch: UiStatePatch): void {
  for (const attributes of patchedKeys(patch)) {
    metric('ui_state.patched_key', 1, { unit: '1', type: 'sum', attributes });
  }
}

function upload(): void {
  if (stopped || !confirmed || inFlight) return;
  if (skipTicks > 0) {
    skipTicks -= 1;
    return;
  }
  const current = readSyncedEntries(localStorage);
  const patch = diffEntries(confirmed, current);
  if (!patch) return;
  recordPatchedKeys(patch);
  inFlight = true;
  void uiStateApi.patchUiState(patch).match(
    () => {
      inFlight = false;
      if (!confirmed) return;
      const next = { ...confirmed, ...patch.set };
      for (const key of patch.remove) delete next[key];
      confirmed = next;
    },
    (error) => {
      inFlight = false;
      skipTicks = FAILURE_BACKOFF_TICKS;
      log.warn('could not save the interface state', { error: error.message });
    },
  );
}

/** Last chance when the page goes away: a keepalive request outlives it. */
function flushOnExit(): void {
  if (stopped || !confirmed || inFlight) return;
  const patch = diffEntries(confirmed, readSyncedEntries(localStorage));
  if (!patch) return;
  const body = JSON.stringify(patch);
  void fetch(procedureUrl('patch'), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body,
    keepalive: body.length < KEEPALIVE_BODY_LIMIT,
  }).catch(() => undefined);
}

function onVisibilityChange(): void {
  if (document.visibilityState === 'hidden') upload();
}

function startUploading(): void {
  if (timer !== null || stopped) return;
  timer = setInterval(upload, SYNC_INTERVAL_MS);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('pagehide', flushOnExit);
}

/**
 * Continue the sync another copy of this module runs in this page. False when
 * there is none, or it had nothing from the server yet: start as usual then.
 *
 * The copy is found on `window`, not through `import.meta.hot`: Vite runs the
 * dispose callbacks of the module that accepts an update only, and that is one
 * of this module's importers.
 */
function takeOver(whenAuthenticated: (callback: () => void) => void): boolean {
  const previous = window.funnyUiStateSync;
  window.funnyUiStateSync = {
    confirmed: () => confirmed,
    stopped: () => stopped,
    stop: stopUiStateSync,
  };
  if (!previous) return false;
  // Stopped by a sign-out: the prefetched answer is the previous account's.
  stopped = previous.stopped();
  confirmed = previous.confirmed();
  previous.stop();
  if (!stopped && !confirmed) return false;
  bootSettled = true;
  ready = Promise.resolve();
  if (!stopped) whenAuthenticated(startUploading);
  return true;
}

/**
 * Start hydration and the upload. `whenAuthenticated` runs its callback once
 * the user is signed in, for a page that loaded before the login.
 */
export function startUiStateSync(deps: {
  whenAuthenticated: (callback: () => void) => void;
}): void {
  if (ready || takeOver(deps.whenAuthenticated)) return;
  const request = window.funnyUiStateRequest
    ? window.funnyUiStateRequest.then(entriesFromResponse)
    : requestStoredState();
  const boot = request.then((server) => {
    if (server) {
      hydrate(server, bootSettled, deps.whenAuthenticated);
      return;
    }
    // Not signed in (or the server did not answer): try again after the login.
    deps.whenAuthenticated(() => {
      if (confirmed || stopped) return;
      void uiStateApi.getUiState().match(
        (response) => hydrate(response.entries, true, deps.whenAuthenticated),
        (error) => log.warn('could not load the interface state', { error: error.message }),
      );
    });
  });
  ready = Promise.race([
    boot,
    new Promise<void>((resolve) => setTimeout(resolve, BOOT_WAIT_MS)),
  ]).then(() => {
    bootSettled = true;
  });
}

/** Resolves once the stored state was applied, or after `BOOT_WAIT_MS`. */
export function uiStateReady(): Promise<void> {
  return ready ?? Promise.resolve();
}

/**
 * Save what changed since the last upload, then stop (before a sign-out): what
 * the browser clears next stays on the server.
 */
export async function finishUiStateSync(): Promise<void> {
  const patch =
    !stopped && confirmed ? diffEntries(confirmed, readSyncedEntries(localStorage)) : null;
  stopUiStateSync();
  if (patch)
    await uiStateApi.patchUiState(patch).match(
      () => undefined,
      () => undefined,
    );
}

/** Stop uploading: what the browser clears next stays on the server. */
export function stopUiStateSync(): void {
  stopped = true;
  confirmed = null;
  if (timer !== null) clearInterval(timer);
  timer = null;
  document.removeEventListener('visibilitychange', onVisibilityChange);
  window.removeEventListener('pagehide', flushOnExit);
}

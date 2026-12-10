/**
 * The interface state that follows a user from one browser to another: the
 * grid, the sidebar, the appearance and the panel sizes. The browser keeps it
 * in `localStorage` (the fast copy every store reads at startup); the server
 * keeps one row per (user, key) in `user_ui_state`, so another browser starts
 * where the last one left off.
 *
 * Only the keys listed here travel. A key not on the list stays in the browser
 * it was written in (device state such as terminal sessions, drafts, scroll
 * positions or log levels), and the server refuses it.
 */

import { z } from 'zod';

/** Exact `localStorage` keys that are synced, by what they hold. */
export const SYNCED_UI_STATE_KEYS = [
  // Grid: its size, the thread in each cell and the selected cell.
  'funny:grid-cols:v1',
  'funny:grid-rows:v1',
  'funny:grid-cells:v1',
  'funny:grid-selected-thread:v1',
  // Sidebar: collapsed or open, the project filter, the expanded projects and
  // the Activity order.
  'sidebar_state',
  'funny:sidebar-projects',
  'funny:sidebar-scratch',
  'funny_expanded_projects',
  'funny:activity-sort',
  // Appearance (the theme is already in the profile).
  'funny_font_size',
  'funny_ui_font',
  'funny_mono_font',
  'funny_reading_font',
  'funny_terminal_font',
  'funny_code_ligatures',
  'funny_hidden_prompt_models',
  'funny_hidden_prompt_models_version',
  // Panels: widths, open docks, each view's workspace and the factory layout.
  'sidebar_width',
  'review_pane_width',
  'review_sub_tab',
  'timeline_visible',
  'tool_panels.open.right',
  'tool_docks.files.open',
  'tool_docks.lanes.open',
  'browser_panel_width',
  'test_viewer_split',
  'views.workspaces.v1',
  'funny:factory-view-layout',
] as const;

/** Key prefixes that are synced: every dockview size and the dockview layout. */
export const SYNCED_UI_STATE_PREFIXES = ['dockview.'] as const;

const SYNCED_KEY_SET: ReadonlySet<string> = new Set(SYNCED_UI_STATE_KEYS);

/** Longest key the server stores. */
export const MAX_UI_STATE_KEY_LENGTH = 128;
/** Longest value the server stores (a dockview layout is a few kilobytes). */
export const MAX_UI_STATE_VALUE_LENGTH = 64 * 1024;
/** Most keys one user may have stored. */
export const MAX_UI_STATE_KEYS = 120;

/** Whether `key` is interface state that follows the user. */
export function isSyncedUiStateKey(key: string): boolean {
  if (key.length === 0 || key.length > MAX_UI_STATE_KEY_LENGTH) return false;
  return SYNCED_KEY_SET.has(key) || SYNCED_UI_STATE_PREFIXES.some((p) => key.startsWith(p));
}

const syncedKey = z.string().refine(isSyncedUiStateKey, 'not a synced interface key');

/** The stored state: key → the exact string `localStorage` holds. */
export type UiStateEntries = Record<string, string>;

export interface UiStateResponse {
  entries: UiStateEntries;
}

/**
 * A `uiState.get` response body as fetched without the tRPC client (plain
 * JSON: the client uses no transformer), for the page's first request.
 */
export const uiStateGetResponseBody = z.object({
  result: z.object({ data: z.object({ entries: z.record(z.string(), z.string()) }) }),
});

/** Keys to write and keys to remove, in one call. A key may not be in both. */
export const uiStatePatchBody = z
  .object({
    set: z.record(syncedKey, z.string().max(MAX_UI_STATE_VALUE_LENGTH)).default({}),
    remove: z.array(syncedKey).max(MAX_UI_STATE_KEYS).default([]),
  })
  .strict()
  .refine((body) => Object.keys(body.set).length <= MAX_UI_STATE_KEYS, 'too many keys')
  .refine(
    (body) => !body.remove.some((key) => Object.hasOwn(body.set, key)),
    'a key is both set and removed',
  );

export type UiStatePatchBody = z.input<typeof uiStatePatchBody>;

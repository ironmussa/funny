import type { DockviewApi, SerializedDockview } from 'dockview-react';

/** Persist the layout at most every 500ms — splitter drags fire dozens of
 *  layout-change events and we don't want to thrash localStorage. */
export const LAYOUT_PERSIST_DEBOUNCE_MS = 500;

export function readStoredSize(key: string): number | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

export function writeStoredSize(key: string, size: number) {
  // Dockview fires `onDidLayoutChange` during initial setup with intermediate
  // values; persisting 0/NaN would clobber the real saved value.
  if (!Number.isFinite(size) || size < 1) return;
  try {
    localStorage.setItem(key, String(Math.round(size)));
  } catch {
    /* ignore quota / privacy-mode errors */
  }
}

/** Minimum-shape check of a stored layout; anything richer is for fromJSON to reject. */
function isSerializedDockview(value: unknown): value is SerializedDockview {
  return typeof value === 'object' && value !== null && 'grid' in value && 'panels' in value;
}

function readStoredLayout(key: string): SerializedDockview | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (isSerializedDockview(parsed)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * A saved layout with the left edge group collapsing to nothing. Layouts saved
 * before openspec `composed-views` collapsed it to a 40px rail holding an
 * expand button; that rail is gone (the global sidebar holds the views), and
 * dockview restores the saved `collapsedSize`, which would leave an empty strip.
 */
export function withLeftCollapsingFully(layout: SerializedDockview): SerializedDockview {
  const left = layout.edgeGroups?.left;
  if (!left || left.collapsedSize === 0) return layout;
  return { ...layout, edgeGroups: { ...layout.edgeGroups, left: { ...left, collapsedSize: 0 } } };
}

/**
 * A saved layout without its popout groups. A popout window can only open from
 * a user gesture: reopened on load the browser blocks it, and the restore
 * fails. The docks in it come back in the main window, by their open flags.
 */
export function withoutPopouts(layout: SerializedDockview): SerializedDockview {
  if (!layout.popoutGroups?.length) return layout;
  const { popoutGroups: _dropped, ...rest } = layout;
  return rest;
}

/** Edge group positions dockview may hold; `clear()` and panel closes keep them. */
const EDGE_POSITIONS = ['left', 'right', 'top', 'bottom'] as const;

export function writeStoredLayout(key: string, layout: SerializedDockview) {
  try {
    localStorage.setItem(key, JSON.stringify(layout));
  } catch {
    /* ignore quota / privacy-mode errors */
  }
}

function clearStoredLayout(key: string) {
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

/**
 * Restore the layout saved under `storageKey` into `api`. Returns true when
 * it was restored and `reconcile` accepted it. Otherwise (no blob, a blob
 * `fromJSON` rejects, or one `reconcile` refuses) the bad blob is cleared and
 * any partial state is wiped; `beforeClose` sees each panel id first.
 */
export function restoreStoredLayout(
  api: DockviewApi,
  storageKey: string,
  reconcile: (api: DockviewApi) => boolean,
  beforeClose?: (panelId: string) => void,
): boolean {
  const storedLayout = readStoredLayout(storageKey);
  if (!storedLayout) return false;
  try {
    api.fromJSON(withLeftCollapsingFully(withoutPopouts(storedLayout)));
    if (reconcile(api)) return true;
  } catch {
    /* fromJSON may have left the dockview in a partial state — wiped below */
  }
  clearStoredLayout(storageKey);
  for (const p of [...api.panels]) {
    beforeClose?.(p.id);
    p.api.close();
  }
  // The caller builds the default layout next, which adds the edge groups
  // again: one a partial restore left behind would make dockview throw.
  for (const position of EDGE_POSITIONS) {
    if (api.getEdgeGroup(position)) api.removeEdgeGroup(position);
  }
  return false;
}

/**
 * Drop the layouts saved before the current layout key, once per load. The
 * right pane's width lived under the inner dockview's key; it is kept, so the
 * pane comes back at the width the user dragged it to.
 */
export function dropRetiredLayouts(
  retiredKeys: readonly string[],
  widthFrom: string,
  widthTo: string,
): void {
  try {
    const width = readStoredSize(widthFrom);
    if (width !== null && readStoredSize(widthTo) === null) writeStoredSize(widthTo, width);
    localStorage.removeItem(widthFrom);
    for (const key of retiredKeys) localStorage.removeItem(key);
  } catch {
    /* ignore quota / privacy-mode errors */
  }
}

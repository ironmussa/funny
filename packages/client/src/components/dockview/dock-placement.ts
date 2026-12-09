import type { AddPanelPositionOptions } from 'dockview-react';

/**
 * Where a dock panel sat when the layout last closed it: the panels it shared
 * a group with, and its tab index there. A dock the user dragged into another
 * dock's group (the browser as a tab beside the review tabs, the Desktop
 * beside the browser) goes back into that group when it reopens, instead of
 * to its default place, which would split the docks the user had nested.
 */
type DockPlacement = { mates: string[]; index: number };

/** The part of a `DockviewApi` this needs: finding a panel and its group's panels. */
type PanelLookup = {
  getPanel(id: string): { group?: { panels: readonly { id: string }[] } } | undefined;
};

const placements = new WeakMap<PanelLookup, Map<string, DockPlacement>>();

function memoryOf(api: PanelLookup): Map<string, DockPlacement> {
  let memory = placements.get(api);
  if (!memory) {
    memory = new Map();
    placements.set(api, memory);
  }
  return memory;
}

/**
 * Remember where each of `panelIds` sits now. Call it for every panel about
 * to be closed BEFORE closing any of them, so panels closed together still
 * name each other.
 */
export function rememberDockPlacements(api: PanelLookup, panelIds: readonly string[]): void {
  const memory = memoryOf(api);
  for (const id of panelIds) {
    const panel = api.getPanel(id);
    if (!panel) continue;
    // A panel being torn down may already have left its group.
    const groupPanels = (panel.group?.panels ?? []).map((p) => p.id);
    memory.set(id, {
      mates: groupPanels.filter((mate) => mate !== id),
      index: groupPanels.indexOf(id),
    });
  }
}

/**
 * The position that puts `panelId` back in the group it was closed from: as a
 * tab beside the first of its former group mates still open. `undefined` when
 * it was alone or none of them is open, so the caller uses its default place.
 */
export function rememberedDockPosition(
  api: PanelLookup,
  panelId: string,
): AddPanelPositionOptions | undefined {
  const mate = rememberedDockMate(api, panelId);
  return mate && { direction: 'within', referencePanel: mate.mateId, index: mate.index };
}

/**
 * The first former group mate of `panelId` still open (passing `isUsable`),
 * and the tab index `panelId` had there. `undefined` when there is none.
 */
export function rememberedDockMate(
  api: PanelLookup,
  panelId: string,
  isUsable: (mateId: string) => boolean = () => true,
): { mateId: string; index: number } | undefined {
  const placement = placements.get(api)?.get(panelId);
  if (!placement) return undefined;
  for (const mateId of placement.mates) {
    const mate = api.getPanel(mateId);
    if (!mate || !isUsable(mateId)) continue;
    return { mateId, index: Math.min(placement.index, mate.group?.panels.length ?? 0) };
  }
  return undefined;
}

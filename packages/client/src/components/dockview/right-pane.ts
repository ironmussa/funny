import type { DockviewApi } from 'dockview-react';

import { isRightPanelId } from '@/lib/dockview-right-panels';

import { writeStoredSize } from './layout-storage';

/** Persist the right group's width (if there is one) under `storageKey`. */
export function persistRightWidth(api: DockviewApi, storageKey: string) {
  const rp = api.panels.find((p) => isRightPanelId(p.id));
  if (rp) writeStoredSize(storageKey, rp.group.width);
}

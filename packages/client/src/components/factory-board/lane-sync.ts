/**
 * How a lane's sync with its base branch reads on screen (openspec
 * factory-lanes D4): one wording and one color for the lane list of the
 * project settings and the factory board.
 */
import type { FactoryLane, FactoryLaneSyncState } from '@funny/shared/contracts/factory';
import type { TFunction } from 'i18next';

import type { LabelBadgeTone } from '@/components/ui/label-badge';

const SYNC_TONE: Record<FactoryLaneSyncState, LabelBadgeTone> = {
  idle: 'neutral',
  merging: 'info',
  resolving: 'warning',
  checking: 'info',
  needs_human: 'danger',
};

/** The sync states in which the factory is working on the sync itself. */
export const LANE_SYNC_IN_FLIGHT: ReadonlySet<FactoryLaneSyncState> = new Set([
  'merging',
  'resolving',
  'checking',
]);

type LaneSync = Pick<FactoryLane, 'syncState' | 'syncError'>;

/** Whether the sync waits at its checks for something outside it (a GitHub limit). */
export const laneSyncIsWaiting = (lane: LaneSync): boolean =>
  lane.syncState === 'checking' && lane.syncError !== null;

/** The chip color of a lane's sync: a sync that waits on a limit is a warning. */
export const laneSyncTone = (lane: LaneSync): LabelBadgeTone =>
  laneSyncIsWaiting(lane) ? 'warning' : SYNC_TONE[lane.syncState];

export function laneSyncLabel(lane: LaneSync, t: TFunction): string {
  if (laneSyncIsWaiting(lane)) {
    return t('settings.projectFactoryLaneSyncWaiting', 'Waiting for GitHub');
  }
  switch (lane.syncState) {
    case 'idle':
      return t('settings.projectFactoryLaneSyncIdle', 'Idle');
    case 'merging':
      return t('settings.projectFactoryLaneSyncMerging', 'Syncing');
    case 'resolving':
      return t('settings.projectFactoryLaneSyncResolving', 'Resolving conflicts');
    case 'checking':
      return t('settings.projectFactoryLaneSyncChecking', 'Checking CI');
    case 'needs_human':
      return t('settings.projectFactoryLaneSyncNeedsHuman', 'Sync needs attention');
  }
}

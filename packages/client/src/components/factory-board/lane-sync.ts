/**
 * How a lane's sync with its base branch reads on screen (openspec
 * factory-lanes D4): one wording and one color for the lane list of the
 * project settings and the factory board.
 */
import type {
  FactoryLane,
  FactoryLaneFinishResult,
  FactoryLaneSyncResult,
  FactoryLaneSyncState,
} from '@funny/shared/contracts/factory';
import type { TFunction } from 'i18next';

import type { LabelBadgeTone } from '@/components/ui/label-badge';
import { toast } from '@/components/ui/toast';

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

/**
 * Tell the member what their "Sync with base" did: the server looks at the
 * lane's base at once, so the toast says what it found, not only that it asked.
 */
export function toastLaneSyncResult(result: FactoryLaneSyncResult, lane: string, t: TFunction) {
  const base = result.base ?? '';
  switch (result.outcome) {
    case 'up-to-date':
      toast.success(
        t(
          'settings.projectFactoryLaneSyncUpToDate',
          'Lane {{name}} is already up to date with {{base}}',
          {
            name: lane,
            base,
          },
        ),
      );
      return;
    case 'started':
      toast.success(
        t('settings.projectFactoryLaneSyncStarted', 'Syncing {{base}} into lane {{name}}', {
          name: lane,
          base,
        }),
      );
      return;
    case 'behind':
      toast.warning(
        t(
          'settings.projectFactoryLaneSyncBehind',
          'Lane {{name}} is behind {{base}}, but the factory is paused: it syncs once the factory runs',
          { name: lane, base },
        ),
      );
      return;
    case 'retried':
      toast.success(
        t('settings.projectFactoryLaneSyncRetried', 'Retrying the sync of lane {{name}}', {
          name: lane,
        }),
      );
      return;
    case 'in-flight':
      toast.info(
        t('settings.projectFactoryLaneSyncInFlight', 'Sync already in progress for lane {{name}}', {
          name: lane,
        }),
      );
      return;
    case 'requested':
      toast.info(
        t(
          'settings.projectFactoryLaneSyncRequested',
          'GitHub could not be read now: the factory checks lane {{name}} on its next pass',
          { name: lane },
        ),
      );
  }
}

/**
 * Tell the member what "Finish lane" did: the final pull request opened, or a
 * lane commit conflicts with the finish branch and the factory's agent settles
 * it (the pull request opens once it is done).
 */
export function toastLaneFinishResult(result: FactoryLaneFinishResult, t: TFunction) {
  if (result.resolving) {
    toast.info(
      t(
        'settings.projectFactoryLaneFinishResolving',
        "Commit {{commit}} conflicts with {{base}}: the factory's agent is settling it on {{branch}}, and the final PR of lane {{name}} opens when it is done",
        {
          commit: result.conflict ?? '',
          base: result.base,
          branch: result.branch,
          name: result.lane,
        },
      ),
    );
    return;
  }
  toast.success(
    t('settings.projectFactoryLaneFinished', 'Opened finish PR #{{number}} for lane {{name}}', {
      number: result.prNumber,
      name: result.lane,
    }),
  );
}

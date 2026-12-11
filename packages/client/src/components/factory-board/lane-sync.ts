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
import { finishFactoryLane } from '@/data/factory/actions';
import { toastError } from '@/lib/toast-error';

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
 * "Finish lane" answers only once the server has read the branches on GitHub
 * and, when the finish branch lacks the lane's base, picked the lane's commits
 * one by one: say at the click that it started and what it is doing. Returns
 * the function that takes the notice down when the answer is in.
 */
export function toastLaneFinishStarted(lane: string, t: TFunction): () => void {
  const id = toast.loading(
    t('settings.projectFactoryLaneFinishStarted', 'Finishing lane {{name}}', { name: lane }),
    {
      description: t(
        'settings.projectFactoryLaneFinishStartedDesc',
        "Checking the lane's branches on GitHub and preparing its final pull request. When the finish branch lacks the lane's base, the lane's own commits are carried over one by one, which can take a minute.",
      ),
      duration: Infinity,
    },
  );
  return () => toast.dismiss(id);
}

const openPullRequest = (url: string | null, t: TFunction) =>
  url
    ? {
        label: t('settings.projectFactoryLaneFinishOpenPr', 'Open pull request'),
        onClick: () => window.open(url, '_blank', 'noopener,noreferrer'),
      }
    : undefined;

/**
 * Tell the member what "Finish lane" did and what comes next: the final pull
 * request opened (from the lane, or from the branch its own commits were
 * carried onto), or a lane commit conflicts with the finish branch and the
 * factory's agent settles it (the pull request opens once it is done).
 * `laneBranch` tells a pull request opened from the lane itself from a carried one.
 */
export function toastLaneFinishResult(
  result: FactoryLaneFinishResult,
  t: TFunction,
  laneBranch?: string,
) {
  const values = {
    commit: result.conflict ?? '',
    base: result.base,
    branch: result.branch,
    name: result.lane,
    number: result.prNumber,
  };
  if (result.resolving) {
    toast.info(
      t(
        'settings.projectFactoryLaneFinishResolvingTitle',
        "Lane {{name}}: the factory's agent is building the final PR",
        values,
      ),
      {
        description: t(
          'settings.projectFactoryLaneFinishResolving',
          "Commit {{commit}} conflicts with {{base}}. The agent settles it on {{branch}}, and the final PR opens on its own when it is done. Follow it from the lane's thread button.",
          values,
        ),
        duration: 12000,
      },
    );
    return;
  }
  const carried = laneBranch !== undefined && result.branch !== laneBranch;
  toast.success(
    t(
      'settings.projectFactoryLaneFinished',
      'Opened finish PR #{{number}} for lane {{name}}',
      values,
    ),
    {
      description: carried
        ? t(
            'settings.projectFactoryLaneFinishedCarried',
            "From {{branch}} into {{base}}: it carries only the lane's own commits, because {{base}} lacks the branch the lane started from. Review and merge it on GitHub.",
            values,
          )
        : t(
            'settings.projectFactoryLaneFinishedDirect',
            'From {{branch}} into {{base}}. Review and merge it on GitHub.',
            values,
          ),
      action: openPullRequest(result.prUrl, t),
      duration: 10000,
    },
  );
}

/**
 * Finish a lane (or build its finish pull request again), saying so while it
 * runs and what came of it; `settled` runs once it answered either way.
 */
export function finishLaneWithToasts(
  projectId: string,
  lane: { name: string; branch: string },
  t: TFunction,
  settled: () => void,
): void {
  const done = toastLaneFinishStarted(lane.name, t);
  const end = () => {
    done();
    settled();
  };
  void finishFactoryLane(projectId, lane.name)
    .map((result) => toastLaneFinishResult(result, t, lane.branch))
    .orTee((error) => toastError(error, 'factory'))
    .match(end, end);
}

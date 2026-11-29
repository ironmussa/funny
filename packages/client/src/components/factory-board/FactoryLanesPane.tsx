/**
 * The factory's lanes as a list, in the "Lanes" tool dock of the factory view
 * (openspec factory-lanes D4). One row per lane of the caller's factories in
 * the project scope: its branch, where its sync with the base branch stands,
 * its sync and final pull requests, and the actions on the branch: sync it
 * with its base now (or retry a sync that needs a person), "Finish lane" once
 * its runs all ended with work merged into it (it opens the pull request a
 * person merges into the base branch), and copy the branch name. A sync is not
 * a run, so it has no card on the board: this list is where a lane whose sync
 * waits for a person or for a GitHub limit says so.
 */
import type { FactoryQueueLane } from '@funny/shared/contracts/factory';
import { Check, Copy, ExternalLink, GitBranch, GitMerge, RefreshCw } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { BranchBadge } from '@/components/BranchBadge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { LabelBadge } from '@/components/ui/label-badge';
import { LoadingState } from '@/components/ui/loading-state';
import { ScrollArea } from '@/components/ui/scroll-area';
import { toast } from '@/components/ui/toast';
import { TooltipIconButton } from '@/components/ui/tooltip-icon-button';
import { finishFactoryLane, syncFactoryLane } from '@/data/factory/actions';
import { useFactoryQueueLanes } from '@/data/factory/hooks';
import { useProjects } from '@/data/projects/hooks';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { useProjectScope } from '@/hooks/use-project-scope';
import { toastError } from '@/lib/toast-error';
import { cn } from '@/lib/utils';

import { LANE_SYNC_IN_FLIGHT, laneSyncIsWaiting, laneSyncLabel, laneSyncTone } from './lane-sync';

const laneKey = (lane: FactoryQueueLane) => `${lane.projectId}:${lane.name}`;

/** Sync the lane with its base now, or retry a sync that needs a person. */
function LaneSyncAction({ lane }: { lane: FactoryQueueLane }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  // The factory is syncing it already, or re-runs a sync that waits for GitHub.
  if (lane.state !== 'active' || LANE_SYNC_IN_FLIGHT.has(lane.syncState)) return null;
  const retry = lane.syncState === 'needs_human';

  const sync = () => {
    setBusy(true);
    void syncFactoryLane(lane.projectId, lane.name)
      .map(() =>
        toast.success(
          t('settings.projectFactoryLaneSyncRequested', 'Sync started for lane {{name}}', {
            name: lane.name,
          }),
        ),
      )
      .orTee((error) => toastError(error, 'factory'))
      .match(
        () => setBusy(false),
        () => setBusy(false),
      );
  };

  return (
    <Button
      variant="outline"
      size="xs"
      disabled={busy}
      onClick={sync}
      data-testid={`factory-view-lane-sync-action-${laneKey(lane)}`}
    >
      <RefreshCw className="icon-xs" />
      {retry
        ? t('settings.projectFactoryLaneSyncRetry', 'Retry sync')
        : t('factoryView.laneSyncNow', 'Sync with base')}
    </Button>
  );
}

function LaneFinishAction({ lane }: { lane: FactoryQueueLane }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  if (!lane.readyToFinish) return null;

  const finish = () => {
    setBusy(true);
    void finishFactoryLane(lane.projectId, lane.name)
      .map((result) =>
        toast.success(
          t(
            'settings.projectFactoryLaneFinished',
            'Opened finish PR #{{number}} for lane {{name}}',
            { number: result.prNumber, name: lane.name },
          ),
        ),
      )
      .orTee((error) => toastError(error, 'factory'))
      .match(
        () => setBusy(false),
        () => setBusy(false),
      );
  };

  return (
    <Button
      variant="outline"
      size="xs"
      disabled={busy}
      onClick={finish}
      data-testid={`factory-view-lane-finish-action-${laneKey(lane)}`}
    >
      <GitMerge className="icon-xs" />
      {t('settings.projectFactoryLaneFinish', 'Finish lane')}
    </Button>
  );
}

function LaneCopyBranch({ lane }: { lane: FactoryQueueLane }) {
  const { t } = useTranslation();
  const [copied, copy] = useCopyToClipboard();
  return (
    <TooltipIconButton
      tooltip={t('factoryView.laneCopyBranch', 'Copy branch name')}
      size="icon-xs"
      onClick={() => void copy(lane.branch)}
      data-testid={`factory-view-lane-copy-branch-${laneKey(lane)}`}
    >
      {copied ? <Check className="icon-xs" /> : <Copy className="icon-xs" />}
    </TooltipIconButton>
  );
}

function LanePrLink({
  href,
  label,
  testId,
}: {
  href: string | null;
  label: string;
  testId: string;
}) {
  if (!href) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 font-mono hover:underline"
      data-testid={testId}
    >
      {label}
      <ExternalLink className="icon-xs" />
    </a>
  );
}

/** Whether the lane's sync has something to say: under way, stuck, or waiting. */
const syncIsShown = (lane: FactoryQueueLane) =>
  lane.syncState !== 'idle' || lane.syncError !== null;

function LaneStateChip({ lane }: { lane: FactoryQueueLane }) {
  const { t } = useTranslation();
  const testId = `factory-view-lane-sync-state-${laneKey(lane)}`;
  if (lane.state === 'finished') {
    return (
      <LabelBadge tone="neutral" data-testid={testId}>
        {t('settings.projectFactoryLaneStateFinished', 'Finished')}
      </LabelBadge>
    );
  }
  if (syncIsShown(lane)) {
    return (
      <LabelBadge tone={laneSyncTone(lane)} data-testid={testId}>
        {laneSyncLabel(lane, t)}
      </LabelBadge>
    );
  }
  if (lane.readyToFinish) {
    return (
      <LabelBadge tone="success" data-testid={testId}>
        {t('factoryView.laneReady', 'Ready to merge')}
      </LabelBadge>
    );
  }
  if (lane.finishPrNumber !== null) {
    return (
      <LabelBadge tone="info" data-testid={testId}>
        {t('factoryView.laneFinishOpen', 'Final PR open')}
      </LabelBadge>
    );
  }
  return (
    <LabelBadge tone="neutral" data-testid={testId}>
      {t('settings.projectFactoryLaneSyncIdle', 'Idle')}
    </LabelBadge>
  );
}

function LaneRow({ lane, projectName }: { lane: FactoryQueueLane; projectName?: string }) {
  const { t } = useTranslation();
  const key = laneKey(lane);
  return (
    <li
      className={cn(
        'border-border/50 flex flex-col gap-1.5 border-b px-3 py-2',
        lane.state === 'finished' && 'opacity-70',
      )}
      data-testid={`factory-view-lane-${key}`}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <BranchBadge branch={lane.branch} size="xs" />
        <LaneCopyBranch lane={lane} />
        <span className="flex-1" />
        <LaneStateChip lane={lane} />
      </div>
      {projectName && <span className="text-muted-foreground truncate">{projectName}</span>}
      {(lane.syncPrNumber !== null || lane.finishPrNumber !== null) && (
        <div className="flex flex-wrap items-center gap-2">
          {lane.syncPrNumber !== null && (
            <LanePrLink
              href={lane.syncPrUrl}
              label={t('settings.projectFactoryLaneSyncPr', 'Sync PR #{{number}}', {
                number: lane.syncPrNumber,
              })}
              testId={`factory-view-lane-sync-pr-${key}`}
            />
          )}
          {lane.finishPrNumber !== null && (
            <LanePrLink
              href={lane.finishPrUrl}
              label={t('settings.projectFactoryLaneFinishPr', 'Finish PR #{{number}}', {
                number: lane.finishPrNumber,
              })}
              testId={`factory-view-lane-finish-pr-${key}`}
            />
          )}
        </div>
      )}
      {lane.syncError && (
        <p
          className={cn(laneSyncIsWaiting(lane) ? 'text-status-warning' : 'text-destructive')}
          data-testid={`factory-view-lane-sync-error-${key}`}
        >
          {lane.syncError}
        </p>
      )}
      {lane.state === 'active' && (
        <div className="flex flex-wrap items-center gap-1.5">
          <LaneSyncAction lane={lane} />
          <LaneFinishAction lane={lane} />
        </div>
      )}
    </li>
  );
}

/** Lanes that need a person first, then the active ones, then the finished ones. */
function laneRank(lane: FactoryQueueLane): number {
  if (lane.state === 'finished') return 3;
  if (lane.syncState === 'needs_human' || lane.readyToFinish) return 0;
  if (syncIsShown(lane) || lane.finishPrNumber !== null) return 1;
  return 2;
}

/** The lanes of the caller's factories in the project scope, in list order. */
export function scopedFactoryLanes(
  lanes: readonly FactoryQueueLane[],
  projectIds: readonly string[],
): FactoryQueueLane[] {
  const scope = new Set(projectIds);
  return lanes
    .filter((lane) => scope.size === 0 || scope.has(lane.projectId))
    .toSorted((a, b) => laneRank(a) - laneRank(b) || a.branch.localeCompare(b.branch));
}

export function FactoryLanesPane() {
  const { t } = useTranslation();
  const lanes = useFactoryQueueLanes();
  const projects = useProjects();
  const { projectIds } = useProjectScope();
  const projectNameById = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );
  const shown = useMemo(() => scopedFactoryLanes(lanes ?? [], projectIds), [lanes, projectIds]);
  const severalProjects = new Set(shown.map((lane) => lane.projectId)).size > 1;

  return (
    <section
      className="flex h-full min-h-0 flex-col text-xs"
      aria-label={t('factoryView.lanes', 'Lanes')}
      data-testid="factory-lanes-pane"
    >
      <header className="border-border/50 flex items-center gap-2 border-b px-3 py-2">
        <GitBranch className="icon-sm text-muted-foreground" />
        <span className="font-medium">{t('factoryView.lanes', 'Lanes')}</span>
        {lanes && <span className="text-muted-foreground">({shown.length})</span>}
      </header>
      {!lanes ? (
        <LoadingState testId="factory-lanes-loading" label={t('common.loading', 'Loading…')} />
      ) : shown.length === 0 ? (
        <EmptyState
          testId="factory-lanes-empty"
          title={t('factoryView.lanesEmpty', 'No lanes')}
          description={t(
            'factoryView.lanesEmptyHint',
            'Issues sent to a lane are worked on its own branch; its lanes show here.',
          )}
        />
      ) : (
        <ScrollArea className="min-h-0 flex-1">
          <ul>
            {shown.map((lane) => (
              <LaneRow
                key={laneKey(lane)}
                lane={lane}
                projectName={severalProjects ? projectNameById.get(lane.projectId) : undefined}
              />
            ))}
          </ul>
        </ScrollArea>
      )}
    </section>
  );
}

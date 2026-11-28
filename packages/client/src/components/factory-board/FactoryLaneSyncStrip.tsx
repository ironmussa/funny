/**
 * The lanes whose sync with their base branch is under way or stuck, above
 * the factory's runs (openspec factory-lanes D4). A sync is not a run, so it
 * has no card: without this strip a board with every issue done says nothing
 * of a lane whose sync pull request waits for a person or for a GitHub limit
 * to be lifted. A lane whose runs all ended, with work merged into it, shows as
 * ready with "Finish lane", which opens the pull request a person merges into
 * the base branch; once that is open, its link. Any other lane in sync shows
 * nothing.
 */
import type { FactoryQueueLane } from '@funny/shared/contracts/factory';
import { ExternalLink, GitMerge, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { BranchBadge } from '@/components/BranchBadge';
import { Button } from '@/components/ui/button';
import { LabelBadge } from '@/components/ui/label-badge';
import { toast } from '@/components/ui/toast';
import { finishFactoryLane, syncFactoryLane } from '@/data/factory/actions';
import { toastError } from '@/lib/toast-error';
import { cn } from '@/lib/utils';

import { laneSyncIsWaiting, laneSyncLabel, laneSyncTone } from './lane-sync';

const laneKey = (lane: FactoryQueueLane) => `${lane.projectId}:${lane.name}`;

function LaneSyncAction({ lane }: { lane: FactoryQueueLane }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  if (lane.syncState !== 'needs_human') return null;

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
      {t('settings.projectFactoryLaneSyncRetry', 'Retry sync')}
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
  if (syncIsShown(lane)) {
    return (
      <LabelBadge tone={laneSyncTone(lane)} data-testid={testId}>
        {laneSyncLabel(lane, t)}
      </LabelBadge>
    );
  }
  return lane.readyToFinish ? (
    <LabelBadge tone="success" data-testid={testId}>
      {t('factoryView.laneReady', 'Ready to merge')}
    </LabelBadge>
  ) : (
    <LabelBadge tone="info" data-testid={testId}>
      {t('factoryView.laneFinishOpen', 'Final PR open')}
    </LabelBadge>
  );
}

function LaneSyncRow({ lane, projectName }: { lane: FactoryQueueLane; projectName?: string }) {
  const { t } = useTranslation();
  const key = laneKey(lane);
  return (
    <li className="flex flex-col gap-1" data-testid={`factory-view-lane-sync-${key}`}>
      <div className="flex flex-wrap items-center gap-2">
        {projectName && <span className="text-muted-foreground">{projectName}</span>}
        <BranchBadge branch={lane.branch} size="xs" />
        <LaneStateChip lane={lane} />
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
        <LaneSyncAction lane={lane} />
        <LaneFinishAction lane={lane} />
      </div>
      {lane.syncError && (
        <p
          className={cn(laneSyncIsWaiting(lane) ? 'text-status-warning' : 'text-destructive')}
          data-testid={`factory-view-lane-sync-error-${key}`}
        >
          {lane.syncError}
        </p>
      )}
    </li>
  );
}

/**
 * One row per active lane of the caller's factories that has something to
 * say: a sync not at rest, work ready to finish, or its final pull request.
 */
export function FactoryLaneSyncStrip({
  lanes,
  projectNameById,
}: {
  lanes: FactoryQueueLane[] | undefined;
  projectNameById: ReadonlyMap<string, string>;
}) {
  const { t } = useTranslation();
  const active = (lanes ?? []).filter(
    (lane) =>
      lane.state === 'active' &&
      (syncIsShown(lane) || lane.readyToFinish || lane.finishPrNumber !== null),
  );
  if (active.length === 0) return null;
  const severalProjects = new Set(active.map((lane) => lane.projectId)).size > 1;
  return (
    <section
      className="border-border/50 flex flex-col gap-1.5 border-b px-4 py-2 text-xs"
      aria-label={t('factoryView.laneSyncs', 'Lane syncs')}
      data-testid="factory-view-lane-syncs"
    >
      <ul className="flex flex-col gap-1.5">
        {active.map((lane) => (
          <LaneSyncRow
            key={laneKey(lane)}
            lane={lane}
            projectName={severalProjects ? projectNameById.get(lane.projectId) : undefined}
          />
        ))}
      </ul>
    </section>
  );
}

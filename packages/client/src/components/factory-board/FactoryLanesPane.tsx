/**
 * The factory's lanes as a list, in the "Factory lanes" dock of the factory view
 * (its own dockview panel with a tab, beside the review panel), with a search
 * that filters them by name, branch, project or pull request number
 * (openspec factory-lanes D4). One row per lane of the caller's factories in
 * the project scope: its branch, where its sync with the base branch stands,
 * when it was last synced, its sync and final pull requests (each branch chip
 * links to GitHub and shows its card on hover), and
 * the actions on the branch: edit the branches it starts from and finishes
 * into (this lane only), sync it
 * with its base now (or retry a sync that needs a person), "Finish lane" once
 * its runs all ended with work merged into it (it opens the pull request a
 * person merges into the base branch). A sync is not
 * a run, so it has no card on the board: this list is where a lane whose sync
 * waits for a person or for a GitHub limit says so.
 */
import type { FactoryQueueLane } from '@funny/shared/contracts/factory';
import type { TFunction } from 'i18next';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CircleDashed,
  GitMerge,
  MessageSquare,
  RefreshCw,
} from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { EmptyState } from '@/components/ui/empty-state';
import { LabelBadge, type LabelBadgeTone } from '@/components/ui/label-badge';
import { LoadingState } from '@/components/ui/loading-state';
import { ScrollArea } from '@/components/ui/scroll-area';
import { SearchBar } from '@/components/ui/search-bar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { syncFactoryLane } from '@/data/factory/actions';
import { useFactoryQueueLanes } from '@/data/factory/hooks';
import { useProjects } from '@/data/projects/hooks';
import { useLeftViewPath } from '@/hooks/use-left-view';
import { useProjectScope } from '@/hooks/use-project-scope';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { timeAgo } from '@/lib/thread-utils';
import { getThreadRoute } from '@/lib/thread-variant';
import { toastError } from '@/lib/toast-error';
import { buildPath } from '@/lib/url';
import { cn } from '@/lib/utils';

import {
  LANE_SYNC_IN_FLIGHT,
  laneSyncIsWaiting,
  laneSyncLabel,
  laneSyncTone,
  finishLaneWithToasts,
  toastLaneSyncResult,
} from './lane-sync';
import { LaneBranchChip } from './LaneBranchCard';
import { LaneBranchesEditor } from './LaneBranchesEditor';
import { LaneFinishCommentsNote, LanePrBadge, laneSyncIsOffered } from './LanePrBadge';

const laneKey = (lane: FactoryQueueLane) => `${lane.projectId}:${lane.name}`;

/** An icon-only lane action; its name and any detail are in the tooltip. */
function LaneActionButton({
  label,
  detail,
  icon,
  busy,
  onClick,
  testId,
}: {
  label: string;
  detail?: string;
  icon: ReactNode;
  busy: boolean;
  onClick: () => void;
  testId: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="outline"
          size="icon-xs"
          disabled={busy}
          onClick={onClick}
          aria-label={detail ? `${label}. ${detail}` : label}
          data-testid={testId}
        >
          {icon}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">
        {label}
        {detail && <span className="text-muted-foreground block">{detail}</span>}
      </TooltipContent>
    </Tooltip>
  );
}

/** Open an agent's thread of the lane beside the factory. */
function LaneThreadButton({
  lane,
  threadId,
  label,
  attempts,
  testId,
}: {
  lane: FactoryQueueLane;
  threadId: string;
  label: string;
  attempts: number;
  testId: string;
}) {
  const { t } = useTranslation();
  const navigate = useStableNavigate();
  const besideQueue = useLeftViewPath();
  const attempt =
    attempts > 1
      ? t('factoryView.laneSyncAttempt', 'Attempt {{count}}', { count: attempts })
      : undefined;
  return (
    <LaneActionButton
      label={label}
      detail={attempt}
      icon={<MessageSquare className="icon-xs" />}
      busy={false}
      onClick={() =>
        navigate(
          besideQueue(
            buildPath(
              getThreadRoute({ id: threadId, projectId: lane.projectId, isScratch: false }),
            ),
          ),
        )
      }
      testId={testId}
    />
  );
}

/**
 * The thread of the agent syncing the lane (resolving its conflicts), opened
 * beside the factory: where a person goes when the sync needs one.
 */
function LaneSyncThreadLink({ lane }: { lane: FactoryQueueLane }) {
  const { t } = useTranslation();
  if (!lane.syncThreadId || lane.syncState === 'idle') return null;
  return (
    <LaneThreadButton
      lane={lane}
      threadId={lane.syncThreadId}
      label={t('factoryView.laneSyncThread', 'Open the sync thread')}
      attempts={lane.syncAttempts}
      testId={`factory-view-lane-sync-thread-${laneKey(lane)}`}
    />
  );
}

/**
 * The thread of the agent building the lane's final pull request (settling
 * the commits that conflict with the finish branch).
 */
function LaneFinishThreadLink({ lane }: { lane: FactoryQueueLane }) {
  const { t } = useTranslation();
  if (!lane.finishThreadId || lane.finishState === 'idle') return null;
  return (
    <LaneThreadButton
      lane={lane}
      threadId={lane.finishThreadId}
      label={t('factoryView.laneFinishThread', 'Open the thread building the final PR')}
      attempts={0}
      testId={`factory-view-lane-finish-thread-${laneKey(lane)}`}
    />
  );
}

/**
 * When the lane was last found to contain its base's head: a sync that merged,
 * or a check that found nothing to bring in.
 */
function laneLastSyncText(lane: FactoryQueueLane, t: TFunction): string {
  if (!lane.lastSyncedAt) return t('factoryView.laneNeverSynced', 'No sync recorded');
  return t('factoryView.laneLastSynced', 'Last sync: {{time}}', {
    time: timeAgo(lane.lastSyncedAt, t),
  });
}

/** Sync the lane with its base now, or retry a sync that needs a person. */
function LaneSyncAction({ lane }: { lane: FactoryQueueLane }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  // The factory is syncing it already, or re-runs a sync that waits for GitHub.
  if (lane.state !== 'active' || LANE_SYNC_IN_FLIGHT.has(lane.syncState)) return null;
  if (!laneSyncIsOffered(lane)) return null;
  const retry = lane.syncState === 'needs_human';

  const sync = () => {
    setBusy(true);
    void syncFactoryLane(lane.projectId, lane.name)
      .map((result) => toastLaneSyncResult(result, lane.name, t))
      .orTee((error) => toastError(error, 'factory'))
      .match(
        () => setBusy(false),
        () => setBusy(false),
      );
  };

  return (
    <LaneActionButton
      label={
        retry
          ? t('settings.projectFactoryLaneSyncRetry', 'Retry sync')
          : t('factoryView.laneSyncNow', 'Sync with base')
      }
      detail={laneLastSyncText(lane, t)}
      icon={<RefreshCw className="icon-xs" />}
      busy={busy}
      onClick={sync}
      testId={`factory-view-lane-sync-action-${laneKey(lane)}`}
    />
  );
}

function LaneFinishAction({ lane }: { lane: FactoryQueueLane }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  if (!lane.readyToFinish) return null;
  const retry = lane.finishState === 'needs_human';

  const finish = () => {
    setBusy(true);
    finishLaneWithToasts(lane.projectId, lane, t, () => setBusy(false));
  };

  return (
    <LaneActionButton
      label={
        retry
          ? t('factoryView.laneFinishRetry', 'Finish lane again')
          : t('settings.projectFactoryLaneFinish', 'Finish lane')
      }
      icon={<GitMerge className="icon-xs" />}
      busy={busy}
      onClick={finish}
      testId={`factory-view-lane-finish-action-${laneKey(lane)}`}
    />
  );
}

/** Whether the lane's sync has something to say: under way, stuck, or waiting. */
const syncIsShown = (lane: FactoryQueueLane) =>
  lane.syncState !== 'idle' || lane.syncError !== null;

/** A lane's state chip: its color and its words. */
interface LaneStateBadge {
  tone: LabelBadgeTone;
  label: string;
}

/** The lane's state as its chip says it: finished, its sync, ready, its final PR, or idle. */
function laneStateBadge(lane: FactoryQueueLane, t: TFunction): LaneStateBadge {
  if (lane.state === 'finished') {
    return { tone: 'neutral', label: t('settings.projectFactoryLaneStateFinished', 'Finished') };
  }
  if (lane.finishState === 'resolving') {
    return { tone: 'warning', label: t('factoryView.laneFinishResolving', 'Building final PR') };
  }
  if (lane.finishState === 'needs_human') {
    return {
      tone: 'danger',
      label: t('factoryView.laneFinishNeedsHuman', 'Final PR needs attention'),
    };
  }
  if (syncIsShown(lane)) return { tone: laneSyncTone(lane), label: laneSyncLabel(lane, t) };
  if (lane.readyToFinish) {
    return { tone: 'success', label: t('factoryView.laneReady', 'Ready to merge') };
  }
  if (lane.finishPrNumber !== null && lane.finishReview === 'changes_requested') {
    return {
      tone: 'danger',
      label: t('factoryBoard.laneDelivery.changesRequested', 'Changes requested'),
    };
  }
  if (lane.finishPrNumber !== null) {
    return { tone: 'info', label: t('factoryView.laneFinishOpen', 'Final PR open') };
  }
  return { tone: 'neutral', label: t('settings.projectFactoryLaneSyncIdle', 'Idle') };
}

function LaneStateChip({
  tone,
  label,
  testId,
}: {
  tone: LabelBadgeTone;
  label: string;
  testId: string;
}) {
  return (
    <LabelBadge tone={tone} data-testid={testId}>
      {label}
    </LabelBadge>
  );
}

/** A warning chip whose details (a list, a reason) are in its tooltip. */
function LaneWarningChip({
  tone,
  icon,
  label,
  children,
  testId,
}: {
  tone: 'warning' | 'neutral';
  icon: ReactNode;
  label: string;
  children: ReactNode;
  testId: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex" tabIndex={0} data-testid={testId}>
          <LabelBadge tone={tone}>
            {icon}
            {label}
          </LabelBadge>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-80">
        {children}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * What the lane holds and what may stop it: its runs, the other lanes it conflicts with, and why its CI may not run.
 */
function LaneDetails({ lane }: { lane: FactoryQueueLane }) {
  const { t } = useTranslation();
  const key = laneKey(lane);
  const conflicts = lane.conflicts ?? [];
  return (
    <div
      className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-1.5"
      data-testid={`factory-view-lane-details-${key}`}
    >
      <span data-testid={`factory-view-lane-runs-${key}`}>
        {t('factoryView.laneRunCounts', '{{open}} open · {{merged}} merged', {
          open: lane.openRunCount,
          merged: lane.mergedRunCount,
        })}
      </span>
      {conflicts.length > 0 && (
        <LaneWarningChip
          tone="warning"
          icon={<AlertTriangle className="icon-xs" />}
          label={t('factoryView.laneConflicts', 'Conflicts with {{count}} lane', {
            count: conflicts.length,
          })}
          testId={`factory-view-lane-conflicts-${key}`}
        >
          <ul className="space-y-1">
            {conflicts.map((conflict) => (
              <li key={conflict.lane}>
                <span className="font-medium">{conflict.lane}</span>
                <span className="block font-mono">{conflict.paths.join(', ')}</span>
              </li>
            ))}
          </ul>
        </LaneWarningChip>
      )}
      {lane.conflicts === null && lane.conflictsNote && (
        <LaneWarningChip
          tone="neutral"
          icon={<CircleDashed className="icon-xs" />}
          label={t('factoryView.laneConflictsUnchecked', 'Conflicts not checked')}
          testId={`factory-view-lane-conflicts-note-${key}`}
        >
          {lane.conflictsNote}
        </LaneWarningChip>
      )}
      {lane.ciWarning && (
        <LaneWarningChip
          tone="warning"
          icon={<AlertCircle className="icon-xs" />}
          label={t('factoryView.laneCiWarning', 'CI may not run')}
          testId={`factory-view-lane-ci-warning-${key}`}
        >
          {lane.ciWarning}
        </LaneWarningChip>
      )}
    </div>
  );
}

function LaneRow({ lane, projectName }: { lane: FactoryQueueLane; projectName?: string }) {
  const { t } = useTranslation();
  const key = laneKey(lane);
  const stateBadge = laneStateBadge(lane, t);
  return (
    <li
      className={cn(
        'border-border/50 flex flex-col gap-1.5 border-b px-3 py-2',
        lane.state === 'finished' && 'opacity-70',
      )}
      data-testid={`factory-view-lane-${key}`}
    >
      {/* One line: the branch, what can be done with it, and its state at the end. */}
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {/* The flow of the lane: the base it syncs from, its branch, the branch it finishes into. */}
        {lane.resolvedBaseBranch && (
          <span
            className="text-muted-foreground inline-flex items-center gap-1"
            data-testid={`factory-view-lane-base-${key}`}
          >
            <LaneBranchChip
              lane={lane}
              branch={lane.resolvedBaseBranch}
              role="base"
              stateLabel={stateBadge.label}
              testId={`factory-view-lane-branch-base-${key}`}
            />
            <ArrowRight className="icon-xs" />
          </span>
        )}
        <LaneBranchChip
          lane={lane}
          branch={lane.branch}
          role="lane"
          stateLabel={stateBadge.label}
          testId={`factory-view-lane-branch-${key}`}
        />
        {lane.resolvedFinishBranch && (
          <span
            className="text-muted-foreground inline-flex items-center gap-1"
            data-testid={`factory-view-lane-finish-${key}`}
          >
            <ArrowRight className="icon-xs" />
            <LaneBranchChip
              lane={lane}
              branch={lane.resolvedFinishBranch}
              role="finish"
              stateLabel={stateBadge.label}
              testId={`factory-view-lane-branch-finish-${key}`}
            />
          </span>
        )}
        <ButtonGroup data-testid={`factory-view-lane-actions-${key}`}>
          {lane.state === 'active' && (
            <>
              <LaneSyncAction lane={lane} />
              <LaneFinishAction lane={lane} />
              <LaneBranchesEditor lane={lane} testKey={key} />
            </>
          )}
          <LaneSyncThreadLink lane={lane} />
          <LaneFinishThreadLink lane={lane} />
        </ButtonGroup>
        <span className="flex-1" />
        <LaneStateChip
          tone={stateBadge.tone}
          label={stateBadge.label}
          testId={`factory-view-lane-sync-state-${key}`}
        />
      </div>
      <LaneDetails lane={lane} />
      {projectName && <span className="text-muted-foreground truncate">{projectName}</span>}
      {(lane.syncPrNumber !== null || lane.finishPrNumber !== null) && (
        <div className="flex flex-wrap items-center gap-2">
          {lane.syncPrNumber !== null && (
            <LanePrBadge
              label={t('factoryView.laneSyncPr', 'Sync PR')}
              projectId={lane.projectId}
              prNumber={lane.syncPrNumber}
              prUrl={lane.syncPrUrl}
              testId={`factory-view-lane-sync-pr-${key}`}
            />
          )}
          {lane.finishPrNumber !== null && (
            <LanePrBadge
              label={t('factoryView.laneBranchFinishPr', 'Final PR')}
              projectId={lane.projectId}
              prNumber={lane.finishPrNumber}
              prUrl={lane.finishPrUrl}
              prState={lane.state === 'finished' ? 'MERGED' : 'OPEN'}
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
      <LaneFinishCommentsNote
        comments={lane.finishComments}
        testId={`factory-view-lane-finish-comments-${key}`}
      />
      {lane.finishError && (
        <p className="text-destructive" data-testid={`factory-view-lane-finish-error-${key}`}>
          {lane.finishError}
        </p>
      )}
    </li>
  );
}

/** Lanes that need a person first, then the active ones, then the finished ones. */
function laneRank(lane: FactoryQueueLane): number {
  if (lane.state === 'finished') return 3;
  if (lane.syncState === 'needs_human' || lane.readyToFinish || lane.conflicts?.length) return 0;
  if (syncIsShown(lane) || lane.finishPrNumber !== null || lane.finishState !== 'idle') return 1;
  return 2;
}

/**
 * Whether the lane matches the search: its name, its branches (base, lane,
 * finish), its project's name or the number of one of its pull requests.
 */
function laneMatchesSearch(
  lane: FactoryQueueLane,
  query: string,
  caseSensitive: boolean,
  projectName?: string,
): boolean {
  const needle = caseSensitive ? query.trim() : query.trim().toLowerCase();
  if (!needle) return true;
  const fields = [
    lane.name,
    lane.branch,
    lane.resolvedBaseBranch,
    lane.resolvedFinishBranch,
    projectName,
    lane.syncPrNumber !== null ? `#${lane.syncPrNumber}` : null,
    lane.finishPrNumber !== null ? `#${lane.finishPrNumber}` : null,
  ];
  return fields.some(
    (field) => !!field && (caseSensitive ? field : field.toLowerCase()).includes(needle),
  );
}

/** The lanes of the caller's factories in the project scope, in list order. */
function scopedFactoryLanes(
  lanes: readonly FactoryQueueLane[],
  projectIds: readonly string[],
): FactoryQueueLane[] {
  const scope = new Set(projectIds);
  return lanes
    .filter((lane) => scope.size === 0 || scope.has(lane.projectId))
    .toSorted((a, b) => laneRank(a) - laneRank(b) || a.branch.localeCompare(b.branch));
}

/** The lanes below the search: loading, none at all, none matching, or the list. */
function LanesBody({
  loaded,
  scopedCount,
  shown,
  projectNameById,
  severalProjects,
}: {
  loaded: boolean;
  scopedCount: number;
  shown: readonly FactoryQueueLane[];
  projectNameById: ReadonlyMap<string, string>;
  severalProjects: boolean;
}) {
  const { t } = useTranslation();
  if (!loaded) {
    return <LoadingState testId="factory-lanes-loading" label={t('common.loading', 'Loading…')} />;
  }
  if (scopedCount === 0) {
    return (
      <EmptyState
        testId="factory-lanes-empty"
        title={t('factoryView.lanesEmpty', 'No lanes')}
        description={t(
          'factoryView.lanesEmptyHint',
          'Issues sent to a lane are worked on its own branch; its lanes show here.',
        )}
      />
    );
  }
  if (shown.length === 0) {
    return (
      <EmptyState
        testId="factory-lanes-no-match"
        title={t('factoryView.lanesNoMatch', 'No lane matches the search')}
      />
    );
  }
  return (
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
  );
}

export function FactoryLanesPane() {
  const { t } = useTranslation();
  const lanes = useFactoryQueueLanes();
  const projects = useProjects();
  const { projectIds } = useProjectScope();
  const [query, setQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const projectNameById = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );
  const scoped = useMemo(() => scopedFactoryLanes(lanes ?? [], projectIds), [lanes, projectIds]);
  const shown = useMemo(
    () =>
      scoped.filter((lane) =>
        laneMatchesSearch(lane, query, caseSensitive, projectNameById.get(lane.projectId)),
      ),
    [scoped, query, caseSensitive, projectNameById],
  );
  const searching = query.trim().length > 0;

  return (
    <section
      className="flex h-full min-h-0 flex-col text-xs"
      aria-label={t('factoryView.factoryLanes', 'Factory lanes')}
      data-testid="factory-lanes-pane"
    >
      {/* The dock's tab says what it is; the top line filters the lanes, like the review's file search. */}
      <div className="border-sidebar-border bg-background border-b px-2 py-1">
        <SearchBar
          query={query}
          onQueryChange={setQuery}
          placeholder={t('factoryView.lanesSearch', 'Filter lanes…')}
          totalMatches={shown.length}
          resultLabel={searching ? `${shown.length}/${scoped.length}` : `${scoped.length}`}
          caseSensitive={caseSensitive}
          onCaseSensitiveChange={setCaseSensitive}
          onClose={query ? () => setQuery('') : undefined}
          autoFocus={false}
          testIdPrefix="factory-lanes-search"
        />
      </div>
      <LanesBody
        loaded={lanes !== undefined}
        scopedCount={scoped.length}
        shown={shown}
        projectNameById={projectNameById}
        severalProjects={new Set(scoped.map((lane) => lane.projectId)).size > 1}
      />
    </section>
  );
}

import {
  Check,
  Cloud,
  CloudCheck,
  CloudDownload,
  Download,
  FolderGit2,
  GitBranch,
  RefreshCw,
  Tag,
  Upload,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import {
  BRANCH_CHIP_CLASSES,
  BRANCH_CHIP_COLOR_CLASSES,
  BRANCH_CHIP_HEIGHT_PX,
  BRANCH_CHIP_OUTLINE_CLASS,
} from '@/components/BranchBadge';
import {
  BranchChangesRow,
  BranchDetailCard,
  BranchHoverCardContent,
  BranchStateRow,
  UpdatedRow,
} from '@/components/BranchDetailCard';
import { Button } from '@/components/ui/button';
import { HighlightText } from '@/components/ui/highlight-text';
import { HoverCard, HoverCardTrigger } from '@/components/ui/hover-card';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { BranchUncommittedStatsDTO } from '@/lib/api/git';
import { branchStateLabel } from '@/lib/branch-state';
import { githubBranchUrl } from '@/lib/github-url';
import { branchColor } from '@/lib/graph-colors';
import type { FoldedRef, GraphBranchSummary } from '@/lib/graph-refs';
import { cn } from '@/lib/utils';

/**
 * Height of one ref chip and the gap between stacked chips, in px (not rem).
 * The commit graph places the node and its leader line at the first chip's
 * center with px arithmetic (`CommitGraphTab`'s row heights and `nodeYForRow`),
 * so the chips must have exactly these sizes. Rem sizes shrink with the root
 * font size and the vertically centered stack drifts below the node, by more
 * with every extra chip.
 */
export const GRAPH_REF_CHIP_HEIGHT_PX = BRANCH_CHIP_HEIGHT_PX;
export const GRAPH_REF_CHIP_GAP_PX = 4;

/**
 * Size of the thread-branch arrowhead and its gap to the chip, in px: the
 * emphasized leader line stops at the arrowhead's base (`GraphCommitRow`), so
 * the head, not the line's round cap, is the arrow's tip.
 */
export const THREAD_BRANCH_MARKER_WIDTH_PX = 7;
const THREAD_BRANCH_MARKER_HEIGHT_PX = 10;
export const THREAD_BRANCH_MARKER_GAP_PX = 2;

/** The label of the card's button; only push, publish and pull have one (`branchActionForRef`). */
function branchActionLabel(t: ReturnType<typeof useTranslation>['t'], branch: GraphBranchSummary) {
  if (branch.primaryAction === 'pull') return t('review.pull', 'Pull');
  if (branch.primaryAction === 'publish') return t('graph.publishBranch', 'Publish');
  return t('review.push', 'Push');
}

function branchActionTooltip(
  t: ReturnType<typeof useTranslation>['t'],
  branch: GraphBranchSummary,
) {
  if (branch.primaryAction === 'pull') return branchActionLabel(t, branch);
  return t('graph.pushBranchToOrigin', {
    branch: branch.branch,
    defaultValue: `Push ${branch.branch} to origin`,
  });
}

function remoteBranchName(refName: string): string {
  const slash = refName.indexOf('/');
  return slash >= 0 ? refName.slice(slash + 1) : refName;
}

function branchNameForRef(ref: FoldedRef): string | null {
  if (ref.kind === 'tag' || ref.name === 'HEAD') return null;
  return ref.kind === 'remote' ? remoteBranchName(ref.name) : ref.name;
}

function displayNameForRef(ref: FoldedRef): string {
  return ref.kind === 'remote' ? remoteBranchName(ref.name) : ref.name;
}

/** True when `ref` is the local branch the open thread works on. */
export function isThreadBranchRef(
  ref: FoldedRef,
  threadBranch: string | null | undefined,
): boolean {
  return !!threadBranch && ref.kind === 'local' && ref.name === threadBranch;
}

/**
 * Arrowhead in front of the chip of the branch the open thread lives on, so
 * clicking a thread shows where it sits in the history. Only the head is drawn:
 * on the commit's first chip the row's leader line is the shaft, so the two read
 * as one arrow. The chips keep their places whichever thread is open.
 */
function ThreadBranchMarker({ branch, color }: { branch: string; color: string }) {
  const { t } = useTranslation();
  const label = t('graph.threadBranchMarker', {
    branch,
    defaultValue: `This thread works on ${branch}`,
  });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={label}
          className="inline-flex shrink-0 items-center text-[color:var(--graph-thread-marker-color)]"
          style={{ '--graph-thread-marker-color': color }}
          data-testid="graph-thread-branch-marker"
        >
          <svg
            viewBox="0 0 7 10"
            width={THREAD_BRANCH_MARKER_WIDTH_PX}
            height={THREAD_BRANCH_MARKER_HEIGHT_PX}
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M0 0 L7 5 L0 10 Z" />
          </svg>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * What the ref is: a branch, a branch checked out in a linked worktree, a lone
 * remote-tracking branch (only on origin, or on origin and behind here), or a
 * tag. A local branch in sync with its remote (the folded local + origin pair)
 * shows a cloud with a check; how far a branch is ahead or behind is not the
 * icon's: the row's sync widget (the ahead / behind arrows) says it.
 */
function renderRefIcon(
  ref: FoldedRef,
  summary: GraphBranchSummary | undefined,
  inWorktree: boolean,
) {
  const props = {
    className: 'icon-chip shrink-0',
    'aria-hidden': true,
    'data-testid': `graph-ref-icon-${ref.name}`,
  } as const;
  if (ref.kind === 'tag') return <Tag {...props} />;
  if (ref.kind === 'remote') {
    return summary?.state === 'remote-only' ? <CloudDownload {...props} /> : <Cloud {...props} />;
  }
  if (inWorktree) return <FolderGit2 {...props} />;
  return ref.syncedRemote && summary?.state === 'synced' ? (
    <CloudCheck {...props} />
  ) : (
    <GitBranch {...props} />
  );
}

/**
 * A branch whose PR is merged. After a squash merge its own commits never join
 * the base branch, so the graph still draws its lane: the chip says the code
 * is already there instead of looking like pending work.
 */
function isMergedRef(ref: FoldedRef): boolean {
  return ref.pullRequest?.state === 'MERGED';
}

function tooltipForRef(
  t: ReturnType<typeof useTranslation>['t'],
  ref: FoldedRef,
  summary: GraphBranchSummary | undefined,
) {
  const pullRequestTooltip = !ref.pullRequest
    ? null
    : isMergedRef(ref)
      ? t('graph.pullRequestMerged', {
          number: ref.pullRequest.number,
          defaultValue: `PR #${ref.pullRequest.number} merged — its code is already in the base branch`,
        })
      : t('graph.pullRequest', {
          number: ref.pullRequest.number,
          state: ref.pullRequest.state,
          defaultValue: `PR #${ref.pullRequest.number} (${ref.pullRequest.state})`,
        });

  let refTooltip: string;
  if (ref.kind === 'tag') {
    refTooltip = ref.name;
  } else if (ref.kind === 'remote') {
    refTooltip = t('graph.remoteBranch', {
      ref: ref.name,
      defaultValue: `${ref.name} (remote branch)`,
    });
  } else if (ref.syncedRemote) {
    refTooltip = t('graph.branchSynced', {
      ref: ref.name,
      remote: ref.syncedRemote,
      defaultValue: ref.isCurrent
        ? `${ref.name} (current branch · in sync with ${ref.syncedRemote})`
        : `${ref.name} (in sync with ${ref.syncedRemote})`,
    });
  } else {
    refTooltip = ref.isCurrent
      ? t('graph.currentBranch', {
          ref: ref.name,
          defaultValue: `${ref.name} (current branch)`,
        })
      : ref.name;
  }

  return [refTooltip, summary ? branchStateLabel(t, summary) : null, pullRequestTooltip]
    .filter(Boolean)
    .join(' · ');
}

function branchChipStatusMeta(
  t: ReturnType<typeof useTranslation>['t'],
  ref: FoldedRef,
  summary: GraphBranchSummary | undefined,
) {
  if (ref.kind === 'tag') return null;
  if (!summary) {
    return null;
  }

  // The badge only says what neither the ref icon nor the row's sync widget
  // says. How many commits are not pushed / not pulled is the row's widget
  // (`graphCommitSyncStats`, drawn beside the chip), so ahead, behind, local
  // only and a folded synced pair show nothing here and diverged shows only
  // its icon. A lone remote's "remote only" is its cloud-down icon.
  switch (summary.state) {
    case 'synced':
      return ref.kind === 'local' && ref.syncedRemote
        ? null
        : {
            icon: Check,
            tooltip: branchStateLabel(t, summary),
          };
    case 'ahead':
    case 'behind':
      return null;
    case 'diverged':
      return {
        icon: RefreshCw,
        tooltip: branchStateLabel(t, summary),
      };
    case 'local-only':
    case 'remote-only':
      return null;
  }
}

function branchActionForRef(ref: FoldedRef, summary: GraphBranchSummary | undefined) {
  if (!summary) return null;
  if (
    ref.kind === 'local' &&
    (summary.primaryAction === 'push' || summary.primaryAction === 'publish')
  ) {
    return { icon: Upload, key: `push:${summary.branch}`, type: 'push' as const };
  }
  if (ref.kind === 'remote' && summary.primaryAction === 'pull' && summary.isCurrent) {
    return { icon: Download, key: `pull:${summary.branch}`, type: 'pull' as const };
  }
  return null;
}

function BranchChipStatus({
  gitRef,
  summary,
}: {
  gitRef: FoldedRef;
  summary: GraphBranchSummary | undefined;
}) {
  const { t } = useTranslation();
  const status = branchChipStatusMeta(t, gitRef, summary);
  if (!status) return null;

  const StatusIcon = status.icon;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className="chip-text inline-flex shrink-0 items-center gap-0.5 rounded-full bg-black/15 px-1 py-px leading-none font-semibold"
          data-testid={`graph-branch-status-${gitRef.name}`}
        >
          <StatusIcon
            className="icon-chip"
            aria-hidden="true"
            data-testid={`graph-branch-status-icon-${gitRef.name}`}
          />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{status.tooltip}</TooltipContent>
    </Tooltip>
  );
}

/** The card's push / pull button for the branch, pulsing while its action runs. */
function BranchActionButton({
  summary,
  action,
  actionInProgress,
  onPushBranch,
  onPullCurrentBranch,
}: {
  summary: GraphBranchSummary;
  action: NonNullable<ReturnType<typeof branchActionForRef>>;
  actionInProgress: string | null;
  onPushBranch: (branch: string) => void;
  onPullCurrentBranch: (branch: string) => void;
}) {
  const { t } = useTranslation();
  const ActionIcon = action.icon;
  const busy = actionInProgress === action.key;
  const run = action.type === 'push' ? onPushBranch : onPullCurrentBranch;
  return (
    <Button
      type="button"
      variant="default"
      size="xs"
      aria-label={branchActionTooltip(t, summary)}
      gap="snug"
      disabled={!!actionInProgress}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        run(summary.branch);
      }}
      data-testid={`graph-branch-action-${summary.branch}`}
    >
      <ActionIcon
        className={cn('icon-sm', busy && 'animate-pulse')}
        data-testid={`graph-branch-action-icon-${summary.branch}`}
      />
      {branchActionLabel(t, summary)}
    </Button>
  );
}

/** The branch's page on GitHub, when the repository is there and the branch is on origin. */
function githubUrlForBranch(
  githubBrowseBaseUrl: string | null,
  summary: GraphBranchSummary | undefined,
): string | null {
  if (!githubBrowseBaseUrl || !summary?.remoteRef) return null;
  return githubBranchUrl(githubBrowseBaseUrl, summary.branch);
}

interface BranchRefDetailProps {
  gitRef: FoldedRef;
  /** The graph's project, named in the card. */
  projectId?: string | null;
  /** The branch is checked out in a linked worktree. */
  inWorktree: boolean;
  summary: GraphBranchSummary | undefined;
  /** The uncommitted changes of the checkout the branch is in, when it has any. */
  uncommitted?: BranchUncommittedStatsDTO;
  /** When the commit the ref is on was made. */
  committedAt?: string;
  githubBrowseBaseUrl: string | null;
  actionInProgress: string | null;
  onPushBranch: (branch: string) => void;
  onPullCurrentBranch: (branch: string) => void;
}

/** The icon of the ref in its card: whether it is on origin is said in words there. */
function detailIconForRef(ref: FoldedRef, inWorktree: boolean) {
  if (ref.kind === 'tag') return Tag;
  return inWorktree ? FolderGit2 : GitBranch;
}

/**
 * The ref's card. It names the branch once: its copies here and on origin have
 * the same name, and the state says which of them exist and how they differ.
 * Its rows are the ones of a thread row's card (`ThreadRowCard`).
 */
function BranchRefDetail({
  gitRef,
  projectId,
  inWorktree,
  summary,
  uncommitted,
  committedAt,
  githubBrowseBaseUrl,
  actionInProgress,
  onPushBranch,
  onPullCurrentBranch,
}: BranchRefDetailProps) {
  const testId = `graph-branch-detail-${gitRef.name}`;
  const action = branchActionForRef(gitRef, summary);
  const githubUrl = githubUrlForBranch(githubBrowseBaseUrl, summary);
  const actionButton =
    summary && action ? (
      <BranchActionButton
        summary={summary}
        action={action}
        actionInProgress={actionInProgress}
        onPushBranch={onPushBranch}
        onPullCurrentBranch={onPullCurrentBranch}
      />
    ) : null;

  return (
    <BranchDetailCard
      branch={summary?.branch ?? gitRef.name}
      projectId={projectId}
      icon={detailIconForRef(gitRef, inWorktree)}
      testId={testId}
      githubUrl={githubUrl}
      actions={actionButton}
    >
      {summary && <BranchStateRow sync={summary} testId={`${testId}-state`} />}
      {uncommitted && (
        <BranchChangesRow
          files={uncommitted.filesChanged}
          linesAdded={uncommitted.linesAdded}
          linesDeleted={uncommitted.linesDeleted}
          testId={`${testId}-changes`}
        />
      )}
      <UpdatedRow at={Date.parse(committedAt ?? '') || 0} testId={`${testId}-updated`} />
    </BranchDetailCard>
  );
}

/** The chip's accessible name: what a click does (focus the branch), then what the ref is. */
function refChipAriaLabel(
  t: ReturnType<typeof useTranslation>['t'],
  focusTarget: string | null,
  refLabel: string,
): string {
  if (!focusTarget) return refLabel;
  return t('graph.focusBranchChip', {
    branch: focusTarget,
    ref: refLabel,
    defaultValue: `Focus on ${focusTarget} · ${refLabel}`,
  });
}

/** The ref's name in the chip, bold for the current branch, with the search match highlighted. */
function RefChipName({
  gitRef,
  hasSearchQuery,
  searchQuery,
  searchCaseSensitive,
}: {
  gitRef: FoldedRef;
  hasSearchQuery: boolean;
  searchQuery: string;
  searchCaseSensitive?: boolean;
}) {
  const displayName = displayNameForRef(gitRef);
  return (
    <span
      className={cn(
        // A branch or tag name is a literal identifier: monospace, like `BranchBadge`.
        'truncate font-mono chip-text leading-tight font-medium whitespace-nowrap',
        gitRef.kind === 'local' && gitRef.isCurrent && 'font-bold',
      )}
    >
      {hasSearchQuery ? (
        <HighlightText text={displayName} query={searchQuery} caseSensitive={searchCaseSensitive} />
      ) : (
        displayName
      )}
    </span>
  );
}

interface GraphRefChipProps extends BranchRefDetailProps {
  color: string;
  hasSearchQuery: boolean;
  searchQuery: string;
  searchCaseSensitive?: boolean;
  isThreadBranch: boolean;
  onFocusBranch?: (branch: string) => void;
}

function GraphRefChip({
  gitRef,
  summary,
  color,
  hasSearchQuery,
  searchQuery,
  searchCaseSensitive,
  isThreadBranch,
  inWorktree,
  onFocusBranch,
  // The rest is what the hover card's branch detail needs.
  ...detail
}: GraphRefChipProps) {
  const { t } = useTranslation();
  // Clicking a branch chip focuses the graph on that branch (the toolbar's
  // "Focus branch"); its details show on hover. A tag has no branch to focus.
  const focusTarget = onFocusBranch ? branchNameForRef(gitRef) : null;
  const refLabel = tooltipForRef(t, gitRef, summary);

  return (
    <div
      // A merged PR is told by its badge and tooltip, not by fading the chip:
      // opacity would also fade the name and let the row show through.
      className={cn(
        // `BranchBadge`'s chip (the chip size every chip shares); its padding is
        // split with the button inside, which carries the focus ring.
        BRANCH_CHIP_CLASSES,
        BRANCH_CHIP_COLOR_CLASSES,
        'max-w-full gap-0.5 px-1 transition-[filter] hover:brightness-90',
        // The thread's chip is outlined in a darker shade of its own color. The
        // ring is inset: the refs line clips at the chip's exact height, so an
        // outer ring would be cut at the top and bottom.
        isThreadBranch && BRANCH_CHIP_OUTLINE_CLASS,
      )}
      style={{
        '--branch-chip-height': `${GRAPH_REF_CHIP_HEIGHT_PX}px`,
        '--branch-color': color,
      }}
      data-testid={`graph-ref-chip-${gitRef.kind}:${gitRef.name}`}
      data-merged={isMergedRef(gitRef) || undefined}
      data-thread-branch={isThreadBranch || undefined}
    >
      <HoverCard openDelay={300} closeDelay={100}>
        <HoverCardTrigger asChild>
          <button
            type="button"
            className={cn(
              'focus-ring-outset inline-flex min-w-0 items-center gap-1 rounded-full px-0.5 text-left',
              focusTarget ? 'cursor-pointer' : 'cursor-default',
            )}
            aria-label={refChipAriaLabel(t, focusTarget, refLabel)}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              if (focusTarget) onFocusBranch?.(focusTarget);
            }}
            data-testid={`graph-branch-info-${gitRef.name}`}
          >
            {renderRefIcon(gitRef, summary, inWorktree)}
            <RefChipName
              gitRef={gitRef}
              hasSearchQuery={hasSearchQuery}
              searchQuery={searchQuery}
              searchCaseSensitive={searchCaseSensitive}
            />
            <BranchChipStatus gitRef={gitRef} summary={summary} />
          </button>
        </HoverCardTrigger>
        <BranchHoverCardContent
          side="bottom"
          align="start"
          onClick={(event) => event.stopPropagation()}
        >
          <BranchRefDetail gitRef={gitRef} summary={summary} inWorktree={inWorktree} {...detail} />
        </BranchHoverCardContent>
      </HoverCard>
    </div>
  );
}

export function GraphRefChips({
  refs,
  branchSummaryByName,
  branchUncommittedStats,
  committedAt,
  worktreeBranches,
  githubBrowseBaseUrl = null,
  projectId,
  actionInProgress,
  color,
  searchQuery,
  searchCaseSensitive,
  threadBranch = null,
  trailing,
  onRefLineClick,
  hasOwnClick,
  onFocusBranch,
  onPushBranch,
  onPullCurrentBranch,
}: {
  refs: FoldedRef[];
  branchSummaryByName: ReadonlyMap<string, GraphBranchSummary>;
  /** Each local branch's uncommitted changes, for its card. */
  branchUncommittedStats?: ReadonlyMap<string, BranchUncommittedStatsDTO>;
  /** When the commit these refs are on was made, for their cards. */
  committedAt?: string;
  /** Branches checked out in a linked worktree: their chip shows a worktree icon. */
  worktreeBranches?: ReadonlySet<string>;
  githubBrowseBaseUrl?: string | null;
  /** The graph's project, named in a chip's card. */
  projectId?: string | null;
  actionInProgress: string | null;
  color: string;
  searchQuery: string;
  /** The search bar's Aa toggle: highlight only exact-case matches. */
  searchCaseSensitive?: boolean;
  /** Branch the open thread works on; its chip gets an arrow marker. */
  threadBranch?: string | null;
  /** Shown after a ref's chip, on its line (its pull request badge). */
  trailing?: (gitRef: FoldedRef) => ReactNode;
  /**
   * Optional click handler for the ref line itself (clicks not stopped by the
   * chip or trailing controls). Returning `true` consumes the click so it does
   * not bubble to the commit row underneath.
   */
  onRefLineClick?: (gitRef: FoldedRef) => boolean;
  /** Whether `onRefLineClick` consumes this line's click: the line then has its own hover. */
  hasOwnClick?: (gitRef: FoldedRef) => boolean;
  /** Click on a branch chip: focus the graph on that branch. */
  onFocusBranch?: (branch: string) => void;
  onPushBranch: (branch: string) => void;
  onPullCurrentBranch: (branch: string) => void;
}) {
  if (refs.length === 0) return null;

  const hasSearchQuery = searchQuery.trim().length > 0;

  return (
    <div
      // Full width, each line stretched: a line's trailing ⋮ menu can sit at its right end.
      className="flex w-full max-w-full min-w-0 shrink-0 flex-col items-stretch gap-[var(--graph-ref-chips-gap)]"
      style={{ '--graph-ref-chips-gap': `${GRAPH_REF_CHIP_GAP_PX}px` }}
      data-testid="graph-ref-chips"
    >
      {refs.map((gitRef) => {
        const branchName = branchNameForRef(gitRef);
        const summary = branchName ? branchSummaryByName.get(branchName) : undefined;
        const isThreadBranch = isThreadBranchRef(gitRef, threadBranch);
        // Each branch keeps its own color, keyed on its name like its lane, not the
        // commit's: that one follows the checked-out branch, so it changed with the
        // open thread and painted every chip of the commit alike. Tags and a
        // detached HEAD take the lane's.
        const chipColor = branchName ? branchColor(branchName) : color;

        const after = trailing?.(gitRef);
        // One line per ref, exactly one chip tall: the commit row places its
        // node at the first chip's center with px arithmetic. The badges after
        // the chip (diff, sync, PR) take the same px height, so a font size
        // setting whose chip height differs cannot clip them.
        return (
          <div
            key={`${gitRef.kind}:${gitRef.name}`}
            // group/ref-line: its branch ⋮ menu shows on hover of this line only.
            className="group/ref-line data-own-click:hover:bg-accent/50 relative flex h-[var(--graph-ref-chip-height)] max-w-full min-w-0 items-center gap-1 rounded-full transition-colors [&_[data-slot=badge]]:h-[var(--graph-ref-chip-height)]"
            style={{ '--graph-ref-chip-height': `${GRAPH_REF_CHIP_HEIGHT_PX}px` }}
            data-ref-line=""
            data-own-click={hasOwnClick?.(gitRef) || undefined}
            data-testid={`graph-ref-line-${gitRef.name}`}
            onClick={
              onRefLineClick
                ? (event) => {
                    if (onRefLineClick(gitRef)) {
                      event.stopPropagation();
                    }
                  }
                : undefined
            }
          >
            {/* The marker hangs in the gap LEFT of the chip (absolute), so
                marking the thread's branch never shifts its chip out of line. */}
            {isThreadBranch && (
              <span
                className="absolute top-1/2 right-full mr-[var(--thread-branch-marker-gap)] inline-flex -translate-y-1/2"
                style={{ '--thread-branch-marker-gap': `${THREAD_BRANCH_MARKER_GAP_PX}px` }}
              >
                <ThreadBranchMarker branch={gitRef.name} color={chipColor} />
              </span>
            )}
            <GraphRefChip
              gitRef={gitRef}
              summary={summary}
              uncommitted={
                gitRef.kind === 'local' ? branchUncommittedStats?.get(gitRef.name) : undefined
              }
              committedAt={committedAt}
              githubBrowseBaseUrl={githubBrowseBaseUrl}
              projectId={projectId}
              actionInProgress={actionInProgress}
              color={chipColor}
              hasSearchQuery={hasSearchQuery}
              searchQuery={searchQuery}
              searchCaseSensitive={searchCaseSensitive}
              isThreadBranch={isThreadBranch}
              inWorktree={gitRef.kind === 'local' && !!worktreeBranches?.has(gitRef.name)}
              onFocusBranch={onFocusBranch}
              onPushBranch={onPushBranch}
              onPullCurrentBranch={onPullCurrentBranch}
            />
            {after}
          </div>
        );
      })}
    </div>
  );
}

import {
  Check,
  Cloud,
  CloudCheck,
  CloudDownload,
  FolderGit2,
  GitBranch,
  type LucideProps,
  RefreshCw,
  Tag,
} from 'lucide-react';
import type { ComponentType, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import {
  BRANCH_CHIP_CLASSES,
  BRANCH_CHIP_COLOR_CLASSES,
  BRANCH_CHIP_HIGHLIGHT_CLASSES,
  BRANCH_HIGHLIGHT_TEXT_CLASSES,
} from '@/components/BranchBadge';
import { HighlightText } from '@/components/ui/highlight-text';
import { Tooltip, TooltipContent, TooltipTrigger, WithTooltip } from '@/components/ui/tooltip';
import { branchStateLabel } from '@/lib/branch-state';
import {
  COLLAPSIBLE_CHIP_CLASSES,
  COLLAPSIBLE_NAME_CLASSES,
  collapseBranchName,
} from '@/lib/collapse-branch-name';
import { branchColor } from '@/lib/graph-colors';
import type { FoldedRef, GraphBranchSummary } from '@/lib/graph-refs';
import { cn } from '@/lib/utils';

/**
 * Gap between stacked ref chips, in px (not rem). The commit graph places the
 * node and its leader line at the first chip's center with px arithmetic
 * (`graphRowHeight`, `nodeYForRow`), from this gap and the chips' height at the
 * font size setting (`useChipHeight`, the `h-chip` the chips and lines render
 * at). A rem size would drift from it, by more with every extra chip.
 */
export const GRAPH_REF_CHIP_GAP_PX = 4;

/**
 * Size of the thread-branch arrowhead and its gap to the chip, in px: the
 * emphasized leader line stops at the arrowhead's base (`GraphCommitRow`), so
 * the head, not the line's round cap, is the arrow's tip. The head has the 5:6
 * shape of the rebase links' (`RebaseCopyLinksOverlay`), larger for a thicker line.
 */
export const THREAD_BRANCH_MARKER_WIDTH_PX = 7;
const THREAD_BRANCH_MARKER_HEIGHT_PX = 8.4;
export const THREAD_BRANCH_MARKER_GAP_PX = 2;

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
function ThreadBranchMarker({ branch }: { branch: string }) {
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
          className={cn('inline-flex shrink-0 items-center', BRANCH_HIGHLIGHT_TEXT_CLASSES)}
          data-testid="graph-thread-branch-marker"
        >
          <svg
            viewBox="0 0 5 6"
            width={THREAD_BRANCH_MARKER_WIDTH_PX}
            height={THREAD_BRANCH_MARKER_HEIGHT_PX}
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M0 0 L5 3 L0 6 Z" />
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

/** The branch's state in its chip. What it means is in the chip's tooltip. */
function BranchChipStatus({
  name,
  icon: StatusIcon,
}: {
  name: string;
  icon: ComponentType<LucideProps>;
}) {
  return (
    <span
      className={cn(
        'chip-text inline-flex shrink-0 items-center gap-0.5 rounded-full bg-black/15 px-1 py-px leading-none font-semibold',
        COLLAPSIBLE_NAME_CLASSES,
      )}
      data-testid={`graph-branch-status-${name}`}
    >
      <StatusIcon
        className="icon-chip"
        aria-hidden="true"
        data-testid={`graph-branch-status-icon-${name}`}
      />
    </span>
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
        COLLAPSIBLE_NAME_CLASSES,
      )}
      data-chip-name=""
    >
      {hasSearchQuery ? (
        <HighlightText text={displayName} query={searchQuery} caseSensitive={searchCaseSensitive} />
      ) : (
        displayName
      )}
    </span>
  );
}

interface GraphRefChipProps {
  gitRef: FoldedRef;
  color: string;
  /** The branch is checked out in a linked worktree. */
  inWorktree: boolean;
  summary: GraphBranchSummary | undefined;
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
}: GraphRefChipProps) {
  const { t } = useTranslation();
  // Clicking a branch chip focuses the graph on that branch (the toolbar's
  // "Focus branch"). A tag has no branch to focus.
  const focusTarget = onFocusBranch ? branchNameForRef(gitRef) : null;
  const refLabel = tooltipForRef(t, gitRef, summary);
  const status = branchChipStatusMeta(t, gitRef, summary);
  const displayName = displayNameForRef(gitRef);

  return (
    <div
      ref={collapseBranchName}
      // A merged PR is told by its badge and tooltip, not by fading the chip:
      // opacity would also fade the name and let the row show through.
      className={cn(
        // `BranchBadge`'s chip (the chip size every chip shares); its padding is
        // split with the button inside, whose focus rings the whole chip.
        BRANCH_CHIP_CLASSES,
        BRANCH_CHIP_COLOR_CLASSES,
        COLLAPSIBLE_CHIP_CLASSES,
        'max-w-full gap-0.5 px-1 transition-[filter] hover:brightness-90',
        // The thread's chip is black, or white on a dark theme.
        isThreadBranch && BRANCH_CHIP_HIGHLIGHT_CLASSES,
      )}
      style={{
        '--branch-color': color,
      }}
      data-testid={`graph-ref-chip-${gitRef.kind}:${gitRef.name}`}
      data-merged={isMergedRef(gitRef) || undefined}
      data-thread-branch={isThreadBranch || undefined}
    >
      <WithTooltip
        label={status ? `${displayName} · ${status.tooltip}` : displayName}
        variant="mono"
        side="top"
      >
        <button
          type="button"
          className={cn(
            'inline-flex min-w-0 items-center gap-1 rounded-full px-0.5 text-left',
            focusTarget ? 'cursor-pointer' : 'cursor-default',
          )}
          data-chip-main=""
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
          {status && <BranchChipStatus name={gitRef.name} icon={status.icon} />}
        </button>
      </WithTooltip>
    </div>
  );
}

export function GraphRefChips({
  refs,
  branchSummaryByName,
  worktreeBranches,
  color,
  searchQuery,
  searchCaseSensitive,
  threadBranch = null,
  trailing,
  onRefLineClick,
  hasOwnClick,
  onFocusBranch,
}: {
  refs: FoldedRef[];
  branchSummaryByName: ReadonlyMap<string, GraphBranchSummary>;
  /** Branches checked out in a linked worktree: their chip shows a worktree icon. */
  worktreeBranches?: ReadonlySet<string>;
  color: string;
  searchQuery: string;
  /** The search bar's Aa toggle: highlight only exact-case matches. */
  searchCaseSensitive?: boolean;
  /** Branch the open thread works on; its chip gets an arrow marker. */
  threadBranch?: string | null;
  /** Shown after a ref's chip, on its line (its pull request badge). */
  trailing?: (gitRef: FoldedRef) => ReactNode;
  /** Click on the ref line itself (not stopped by the chip or the trailing controls). */
  onRefLineClick?: (gitRef: FoldedRef) => void;
  /** Whether `onRefLineClick` does something on this line: the line then has a hover. */
  hasOwnClick?: (gitRef: FoldedRef) => boolean;
  /** Click on a branch chip: focus the graph on that branch. */
  onFocusBranch?: (branch: string) => void;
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
            className="group/ref-line data-own-click:hover:bg-accent/50 h-chip [&_[data-slot=badge]]:h-chip relative flex max-w-full min-w-0 items-center gap-1 rounded-full transition-colors data-own-click:cursor-pointer"
            data-own-click={hasOwnClick?.(gitRef) || undefined}
            data-testid={`graph-ref-line-${gitRef.name}`}
            onClick={onRefLineClick && (() => onRefLineClick(gitRef))}
          >
            {/* The marker hangs in the gap LEFT of the chip (absolute), so
                marking the thread's branch never shifts its chip out of line. */}
            {isThreadBranch && (
              <span
                className="absolute top-1/2 right-full mr-[var(--thread-branch-marker-gap)] inline-flex -translate-y-1/2"
                style={{ '--thread-branch-marker-gap': `${THREAD_BRANCH_MARKER_GAP_PX}px` }}
              >
                <ThreadBranchMarker branch={gitRef.name} />
              </span>
            )}
            <GraphRefChip
              gitRef={gitRef}
              summary={summary}
              color={chipColor}
              hasSearchQuery={hasSearchQuery}
              searchQuery={searchQuery}
              searchCaseSensitive={searchCaseSensitive}
              isThreadBranch={isThreadBranch}
              inWorktree={gitRef.kind === 'local' && !!worktreeBranches?.has(gitRef.name)}
              onFocusBranch={onFocusBranch}
            />
            {after}
          </div>
        );
      })}
    </div>
  );
}

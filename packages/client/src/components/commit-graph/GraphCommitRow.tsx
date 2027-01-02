import { useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import {
  type BranchMenuContext,
  GraphRefBranchMenu,
} from '@/components/commit-graph/BranchActionsMenu';
import { BranchUncommittedDiffStats } from '@/components/commit-graph/BranchDiffStats';
import { CommitActionsMenu } from '@/components/commit-graph/CommitActionsMenu';
import {
  type GraphEntry,
  hasDistinctCommitterIdentity,
  nodeYForRow,
  TITLE_PX,
  titleYForRow,
} from '@/components/commit-graph/graph-entry';
import {
  GraphCommitKindChip,
  graphCommitTitle,
  hasCommitKind,
} from '@/components/commit-graph/GraphCommitKindChip';
import {
  graphCommitSyncStats,
  GraphCommitTime,
} from '@/components/commit-graph/GraphCommitMarkers';
import { GraphGutter } from '@/components/commit-graph/GraphGutter';
import { GraphNodeTooltipContent } from '@/components/commit-graph/GraphNodeTooltip';
import {
  GRAPH_REF_CHIP_GAP_PX,
  GraphRefChips,
  isThreadBranchRef,
} from '@/components/commit-graph/GraphRefChips';
import { RefLeaderLine, ThreadBranchLine } from '@/components/commit-graph/RefLeaderLine';
import { type GitStat, GitStatGroup } from '@/components/git/GitStatChip';
import { PRBadge } from '@/components/PRBadge';
import { HighlightText } from '@/components/ui/highlight-text';
import { HoverTimeMenu } from '@/components/ui/hover-time-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useChipHeight } from '@/hooks/use-chip-height';
import { useGraphMetrics } from '@/hooks/use-graph-metrics';
import type { BranchUncommittedStatsDTO, GitRebaseReflogEventDTO } from '@/lib/api/git';
import { useCachedAvatar } from '@/lib/avatar-cache';
import { type BranchCleanupContext, branchCleanupTargets } from '@/lib/branch-cleanup';
import type { GraphRow } from '@/lib/git-graph-lanes';
import { githubCommitUrlForRemoteCommit } from '@/lib/github-url';
import { graphLanePastel } from '@/lib/graph-colors';
import {
  commitSyncActions,
  foldGraphRefs,
  type FoldedRef,
  type GraphBranchSummary,
  type GraphNodeParentLabel,
  pinDefaultBranchFirst,
  isStashRef,
  threadBaseBranchesAt,
} from '@/lib/graph-refs';
import { cn } from '@/lib/utils';

export interface GraphCommitRowProps {
  entry: GraphEntry;
  graphRow: GraphRow | undefined;
  laneCount: number;
  gutterWidth: number;
  graphViewportWidth: number;
  graphScrollLeft: number;
  selected: boolean;
  avatarUrl: string | undefined;
  committerAvatarUrl: string | undefined;
  githubBrowseBaseUrl: string | null;
  effectiveThreadId: string | undefined;
  projectModeId: string | null;
  /** The graph's project: its PR chips open funny's PR view. */
  prProjectId?: string;
  /** Opens the new-thread composer on a branch; null when there is no project. */
  onCreateThreadFromBranch: ((branch: string) => void) | null;
  /** Focuses the graph on a branch (it becomes the trunk on the first lane). */
  onFocusBranch?: (branch: string) => void;
  branchSummaryByName: ReadonlyMap<string, GraphBranchSummary>;
  /** Uncommitted lines of each checked-out branch, shown beside its chip. */
  branchUncommittedStats?: ReadonlyMap<string, BranchUncommittedStatsDTO>;
  /** Opens the uncommitted-changes dialog for a branch with dirty working-tree files. */
  onSelectUncommittedBranch?: (stats: BranchUncommittedStatsDTO) => void;
  /** Branches checked out in a linked worktree: their chip shows a worktree icon. */
  worktreeBranches?: ReadonlySet<string>;
  /** What the ⋮ menu needs to offer removing worktrees and deleting branches. */
  branchCleanupContext?: BranchCleanupContext | null;
  /** Reloads the graph and its checkouts after a worktree or branch is removed. */
  onAfterBranchCleanup?: () => void;
  onPushBranch: (branch: string) => void;
  onPullCurrentBranch: (branch: string) => void;
  rebaseEvents: GitRebaseReflogEventDTO[];
  onSelectRebaseEvent: (event: GitRebaseReflogEventDTO) => void;
  forkedFromRefLabel: string | null;
  parentLabel: GraphNodeParentLabel | null;
  /** Branch label → its tip's lane pastel (tooltip branch dots). */
  branchColorByLabel: ReadonlyMap<string, string>;
  unpushed: boolean;
  unpulled: boolean;
  /** The size of the run of unpushed / unpulled commits this commit is the newest of (see `syncRunCounts`). */
  unpushedCount?: number;
  unpulledCount?: number;
  /** Active filter query — highlights matching substrings in the title & refs. */
  searchQuery: string;
  /** The search bar's Aa toggle: highlight only exact-case matches. */
  searchCaseSensitive?: boolean;
  /** Branch the open thread works on; its chip gets an arrow marker. */
  threadBranch: string | null;
  /** The project's default branch: its chip goes first on its commit. */
  defaultBranch: string | null;
  transform: number;
  rowHeight: number;
  onSelect: () => void;
}

/** The props that differ per row; the list builds them for each visible commit. */
type GraphCommitRowOwnKeys =
  | 'entry'
  | 'graphRow'
  | 'selected'
  | 'avatarUrl'
  | 'committerAvatarUrl'
  | 'rebaseEvents'
  | 'forkedFromRefLabel'
  | 'parentLabel'
  | 'unpushed'
  | 'unpulled'
  | 'unpushedCount'
  | 'unpulledCount'
  | 'transform'
  | 'rowHeight'
  | 'branchUncommittedStats'
  | 'onSelect';

export type GraphCommitRowOwnProps = Pick<GraphCommitRowProps, GraphCommitRowOwnKeys>;

/** The row props every commit row shares. */
export type GraphCommitRowSharedProps = Omit<GraphCommitRowProps, GraphCommitRowOwnKeys>;

/**
 * The node avatar and, when the committer differs from the author, the
 * committer's, both served from the short-TTL blob cache so scrolling the
 * virtualized list doesn't re-hit GitHub for the same image (avoids 429s).
 */
function useRowAvatars(
  entry: GraphEntry,
  avatarUrl: string | undefined,
  committerAvatarUrl: string | undefined,
) {
  const cachedAvatarUrl = useCachedAvatar(avatarUrl);
  const hasDistinctCommitter = hasDistinctCommitterIdentity(entry);
  const cachedCommitterAvatarUrl = useCachedAvatar(
    hasDistinctCommitter ? committerAvatarUrl : undefined,
  );
  return { cachedAvatarUrl, hasDistinctCommitter, cachedCommitterAvatarUrl };
}

/**
 * True when an event on the row started in the row's own DOM. React bubbles
 * events from portals (the actions menu, its confirm dialogs) up the component
 * tree, so without this a click on "Discard stash" or "Reset" in a dialog also
 * selected the row and opened the commit details.
 */
export function isFromInsideRow(e: { currentTarget: Element; target: EventTarget }): boolean {
  return e.target instanceof Node && e.currentTarget.contains(e.target);
}

/**
 * True when an event is the commit's own. The branch / tag lines are drawn in
 * the row of the commit they point at, but they are not part of it: a click or
 * a key there acts on the branch, or on nothing, never on the commit.
 */
function isCommitEvent(e: { currentTarget: Element; target: EventTarget }): boolean {
  return (
    isFromInsideRow(e) && !(e.target instanceof Element && e.target.closest('[data-ref-lines]'))
  );
}

/** One pull request's identity among a row's refs. */
function pullRequestKey(pr: NonNullable<FoldedRef['pullRequest']>): string {
  return pr.url || String(pr.number);
}

/**
 * The refs on one commit row, folded and ordered for its chips, plus what its
 * actions menu offers: PR links, pushable branches, merge targets, thread bases.
 */
function useCommitRowRefs(
  entry: GraphEntry,
  defaultBranch: string | null,
  branchSummaryByName: ReadonlyMap<string, GraphBranchSummary>,
  branchCleanupContext: BranchCleanupContext | null = null,
) {
  const foldedRefs = useMemo(
    () => pinDefaultBranchFirst(foldGraphRefs(entry.refs, entry.headBranch), defaultBranch),
    [entry.refs, entry.headBranch, defaultBranch],
  );
  // The ref whose line shows each pull request: the first that carries it.
  const prOwner = useMemo(() => {
    const owners = new Map<string, FoldedRef>();
    for (const ref of foldedRefs) {
      const key = ref.pullRequest && pullRequestKey(ref.pullRequest);
      if (key && !owners.has(key)) owners.set(key, ref);
    }
    return owners;
  }, [foldedRefs]);
  // The menu's push / pull entries follow one rule
  // (`commitSyncActions`): push a branch ahead of origin or not on it, pull the
  // current branch when it is behind.
  const syncActions = useMemo(
    () => commitSyncActions(foldedRefs, branchSummaryByName),
    [foldedRefs, branchSummaryByName],
  );
  const targetBranches = useMemo(
    () =>
      foldedRefs.flatMap((ref) =>
        ref.kind === 'local' &&
        ref.name !== 'HEAD' &&
        !isStashRef(ref.name) &&
        !branchSummaryByName.get(ref.name)?.isCurrent
          ? [ref.name]
          : [],
      ),
    [branchSummaryByName, foldedRefs],
  );
  const threadBranches = useMemo(() => threadBaseBranchesAt(foldedRefs), [foldedRefs]);
  const isStashTip = useMemo(() => foldedRefs.some((ref) => isStashRef(ref.name)), [foldedRefs]);
  const cleanupTargets = useMemo(
    () => branchCleanupTargets(foldedRefs, branchSummaryByName, branchCleanupContext),
    [foldedRefs, branchSummaryByName, branchCleanupContext],
  );
  return {
    cleanupTargets,
    foldedRefs,
    prOwner,
    syncActions,
    targetBranches,
    threadBranches,
    isStashTip,
  };
}

/**
 * The row's menus and the node's tooltip mount the first time the pointer or
 * the focus reaches the row. Nothing of them shows before that, and mounting
 * them for every row that scrolls into view made the scroll stutter. They stay
 * mounted afterwards: an open menu or its dialog outlives the hover.
 */
function useControlsOnReach() {
  const [controlsMounted, setControlsMounted] = useState(false);
  const mount = () => setControlsMounted(true);
  return { controlsMounted, reachHandlers: { onPointerEnter: mount, onFocus: mount } };
}

/**
 * The background of a row without branch lines. One with them has none of its
 * own: `CommitLineHighlight` covers the commit's line only.
 */
function rowHighlightClass(selected: boolean, hasRefs: boolean): string {
  if (hasRefs) return '';
  return selected ? 'bg-sidebar-accent text-sidebar-accent-foreground' : 'hover:bg-accent/50';
}

/**
 * The hover and the selection of the commit's own line, in a row with branch
 * lines above it. Those lines are not the commit: hovering one does not light it.
 */
function CommitLineHighlight({ top, selected }: { top: number; selected: boolean }) {
  return (
    <div
      aria-hidden
      className={cn(
        'pointer-events-none absolute inset-x-0 top-[var(--commit-line-top)] bottom-0 -z-10',
        selected
          ? 'bg-sidebar-accent'
          : 'bg-accent/50 opacity-0 group-hover/commit-row:opacity-100 group-has-[[data-ref-lines]:hover]/commit-row:opacity-0',
      )}
      style={{ '--commit-line-top': `${top}px` }}
      data-selected={selected || undefined}
      data-testid="graph-commit-line-highlight"
    />
  );
}

/** One commit row: graph gutter + subject/refs + author avatar, hash, link. */
export function GraphCommitRow({
  row,
  shared,
}: {
  row: GraphCommitRowOwnProps;
  shared: GraphCommitRowSharedProps;
}) {
  const {
    entry,
    graphRow,
    laneCount,
    gutterWidth,
    graphViewportWidth,
    graphScrollLeft,
    selected,
    avatarUrl,
    committerAvatarUrl,
    githubBrowseBaseUrl,
    effectiveThreadId,
    projectModeId,
    prProjectId,
    onCreateThreadFromBranch,
    onFocusBranch,
    branchSummaryByName,
    branchUncommittedStats,
    onSelectUncommittedBranch,
    worktreeBranches,
    branchCleanupContext,
    onAfterBranchCleanup,
    onPushBranch,
    onPullCurrentBranch,
    rebaseEvents,
    onSelectRebaseEvent,
    forkedFromRefLabel,
    parentLabel,
    branchColorByLabel,
    unpushed,
    unpulled,
    unpushedCount,
    unpulledCount,
    searchQuery,
    searchCaseSensitive,
    threadBranch,
    defaultBranch,
    transform,
    rowHeight,
    onSelect,
  }: GraphCommitRowProps = { ...shared, ...row };
  const { t } = useTranslation();
  const { controlsMounted, reachHandlers } = useControlsOnReach();

  const { cachedAvatarUrl, hasDistinctCommitter, cachedCommitterAvatarUrl } = useRowAvatars(
    entry,
    avatarUrl,
    committerAvatarUrl,
  );

  // Render branch/tag refs with the same powerline component used across the
  // app (sidebar, kanban, …). The chip color derives from the commit's own
  // graph-lane color, then `pastelize()`'d into the same soft pastel range as
  // the project-selection palette — so the chip reads as a project-style pastel
  // while still sharing its lane's hue (it matches the gutter line). Branches on
  // different lanes get different hues. Multiple refs on one commit darken
  // progressively (same degraded-color approach as the sidebar project
  // powerline): first chip = the pastel, each next a shade darker.
  //
  // GitKraken-style ref folding: when a local branch and its remote-tracking
  // branch (`feat/x` + `origin/feat/x`) decorate the SAME commit, they're in
  // sync, so we collapse the pair into ONE chip. Each chip carries a SINGLE
  // icon that says what it is: a local branch shows `GitBranch`, or
  // `FolderGit2` when it is checked out in a linked worktree; a lone
  // remote-tracking branch shows `Cloud`, a tag shows `Tag`. Whether a branch is
  // pushed is the row's sync widget (its ahead / behind arrows), not the icon.
  const lanePastel = graphLanePastel(graphRow?.nodeColor ?? 0);
  const rowRefs = useCommitRowRefs(entry, defaultBranch, branchSummaryByName, branchCleanupContext);
  const { foldedRefs } = rowRefs;
  // The commit's not pushed / not pulled widget. In a row with branch/tag
  // chips it sits beside the first chip, which is where the branch's own count
  // would be; otherwise it ends the title line.
  const syncStats = graphCommitSyncStats({
    unpushed,
    unpulled,
    unpushedCount,
    unpulledCount,
    shortHash: entry.shortHash,
  });

  const githubUrl = githubCommitUrlForRemoteCommit(githubBrowseBaseUrl, entry.hash, unpushed);

  // When the row carries a branch/tag powerline, raise the node to the chip's
  // vertical center so the leader line is a straight horizontal that exits the
  // side of the avatar (instead of an L from the row-centered node). The chip
  // sits in a line of its height (`h-chip`) above a 6px gap and the title; since the info
  // column is centered, derive its center from the same constants the row-height
  // math uses, so it scales with the font-size setting.
  // The chip line and title line get EXPLICIT heights below so this arithmetic
  // matches the rendered DOM exactly — otherwise line-height/padding rounding
  // leaves the leader line a couple px off the chip's true center.
  const hasRefs = foldedRefs.length > 0;
  const titleLineH = Math.round(TITLE_PX * 1.5);
  const chipHeight = useChipHeight();
  const chipCenterY = nodeYForRow(entry, rowHeight, chipHeight);
  const nodeYFrac = hasRefs ? chipCenterY / rowHeight : 0.5;
  const refLine = {
    graphRow,
    refs: foldedRefs,
    threadBranch,
    graphScrollLeft,
    graphViewportWidth,
    y: chipCenterY,
  };

  return (
    <>
      <div
        style={{
          '--graph-row-height': `${rowHeight}px`,
          '--graph-row-top': `${transform}px`,
        }}
        className="absolute top-0 left-0 h-[var(--graph-row-height)] w-full [transform:translateY(var(--graph-row-top))]"
      >
        <div
          role="button"
          tabIndex={0}
          onClick={(e) => {
            if (isCommitEvent(e)) onSelect();
          }}
          onKeyDown={(e) => {
            if (isCommitEvent(e)) activateOnEnterOrSpace(e, onSelect);
          }}
          {...reachHandlers}
          className={cn(
            'group group/commit-row relative isolate flex h-full w-full cursor-pointer items-center gap-2 overflow-hidden pl-3 pr-2 text-left transition-colors',
            rowHighlightClass(selected, hasRefs),
            // The base commit a focused branch starts from: there, but not part of the branch.
            entry.boundary && 'text-muted-foreground',
          )}
          title={
            entry.boundary
              ? t('graph.focusBoundary', 'The branch starts from this commit of its base')
              : undefined
          }
          data-boundary={entry.boundary ? 'true' : undefined}
          data-testid={`graph-commit-${entry.shortHash}`}
        >
          {hasRefs && (
            <CommitLineHighlight
              top={titleYForRow(entry, rowHeight, chipHeight) - titleLineH / 2 - 3}
              selected={selected}
            />
          )}
          {/* Leader line tying the branch/tag chip to its commit node, so it's
            unambiguous which node the powerline belongs to. The node is raised to
            the chip's level (see nodeYFrac), so this is a straight horizontal line
            exiting the side of the avatar, in the node's lane color. Drawn first so
            it sits behind the node disc and the chip. */}
          <RefLeaderLine {...refLine} color={lanePastel} />
          {/* Layout: graph | commit info, with branch/tag chips above the title. */}
          {graphRow && (
            <GraphCommitNode
              entry={entry}
              graphRow={graphRow}
              laneCount={laneCount}
              gutterWidth={gutterWidth}
              graphViewportWidth={graphViewportWidth}
              graphScrollLeft={graphScrollLeft}
              rowHeight={rowHeight}
              nodeYFrac={nodeYFrac}
              avatarUrl={cachedAvatarUrl}
              committerAvatarUrl={cachedCommitterAvatarUrl}
              hasDistinctCommitter={hasDistinctCommitter}
              forkedFromRefLabel={forkedFromRefLabel}
              parentLabel={parentLabel}
              branchColorByLabel={branchColorByLabel}
              unpushed={unpushed}
              highlighted={foldedRefs.some((ref) => isThreadBranchRef(ref, threadBranch))}
              controlsMounted={controlsMounted}
            />
          )}
          {/* Commit info: title line, optional branch/tag chips above it. */}
          <div className="flex min-w-0 flex-1 flex-col justify-center pl-1">
            {/* Branch/tag chips on their own line above the commit title. */}
            {foldedRefs.length > 0 && (
              <GraphCommitRefsLine
                foldedRefs={foldedRefs}
                prOwner={rowRefs.prOwner}
                prProjectId={prProjectId}
                branchSummaryByName={branchSummaryByName}
                branchUncommittedStats={branchUncommittedStats}
                onSelectUncommittedBranch={onSelectUncommittedBranch}
                worktreeBranches={worktreeBranches}
                color={lanePastel}
                searchQuery={searchQuery}
                searchCaseSensitive={searchCaseSensitive}
                threadBranch={threadBranch}
                branchMenu={{
                  cleanupTargets: rowRefs.cleanupTargets,
                  syncActions: rowRefs.syncActions,
                  targetBranches: rowRefs.targetBranches,
                  threadBranches: rowRefs.threadBranches,
                  effectiveThreadId,
                  projectModeId,
                  onFocusBranch,
                  onPushBranch,
                  onPullCurrentBranch,
                  onCreateThreadFromBranch,
                  onAfterBranchCleanup,
                }}
                syncStats={syncStats}
                controlsMounted={controlsMounted}
              />
            )}
            {/* Rem-based title/meta sizes, identical across every tab. */}
            <div
              className="flex h-[var(--graph-title-line-height)] w-full min-w-0 shrink-0 items-center gap-1.5"
              style={{ '--graph-title-line-height': `${titleLineH}px` }}
            >
              <HighlightText
                text={graphCommitTitle(entry)}
                query={searchQuery}
                caseSensitive={searchCaseSensitive}
                className="text-foreground min-w-0 flex-1 truncate text-xs leading-tight font-medium"
              />
              <GitStatGroup
                stats={[
                  {
                    key: 'kind',
                    node: hasCommitKind(entry) && (
                      <GraphCommitKindChip
                        entry={entry}
                        githubBrowseBaseUrl={githubBrowseBaseUrl}
                      />
                    ),
                  },
                  ...(foldedRefs.length === 0 ? syncStats : []),
                ]}
                data-testid={`graph-commit-stats-${entry.shortHash}`}
              />
            </div>
          </div>
          <GraphCommitRowActions
            entry={entry}
            rowHeight={rowHeight}
            githubUrl={githubUrl}
            isStashTip={rowRefs.isStashTip}
            effectiveThreadId={effectiveThreadId}
            projectModeId={projectModeId}
            rebaseEvents={rebaseEvents}
            onSelectRebaseEvent={onSelectRebaseEvent}
            controlsMounted={controlsMounted}
          />
        </div>
      </div>
      <ThreadBranchLine {...refLine} rowTop={transform} rowHeight={rowHeight} />
    </>
  );
}

interface GraphCommitRowActionsProps extends Pick<
  GraphCommitRowProps,
  | 'entry'
  | 'rowHeight'
  | 'effectiveThreadId'
  | 'projectModeId'
  | 'rebaseEvents'
  | 'onSelectRebaseEvent'
> {
  /** The commit's page on GitHub, or null when it has none. */
  githubUrl: string | null;
  /** True when the commit is the tip of `refs/stash`. */
  isStashTip: boolean;
  /** The row was hovered or focused: mount its menu. */
  controlsMounted: boolean;
}

/**
 * The row's last cell. Time ↔ kebab swap (same component as the sidebar thread
 * rows): the relative date rests here and the per-commit actions menu reveals
 * on hover, so the two share one cell instead of each reserving width.
 */
function GraphCommitRowActions({
  entry,
  rowHeight,
  githubUrl,
  isStashTip,
  effectiveThreadId,
  projectModeId,
  rebaseEvents,
  onSelectRebaseEvent,
  controlsMounted,
}: GraphCommitRowActionsProps) {
  // Keep the kebab pinned (and the time hidden) while its dropdown is open.
  const [menuOpen, setMenuOpen] = useState(false);
  const commitTime = useMemo(
    () => <GraphCommitTime committedAt={entry.committedAt} />,
    [entry.committedAt],
  );
  const titleLineH = Math.round(TITLE_PX * 1.5);
  const chipHeight = useChipHeight();
  return (
    // Aligned with the title line, not the row's middle: in a row with
    // branch/tag chips the middle is the chip line.
    <div
      className="mt-[var(--graph-time-margin-top)] flex h-[var(--graph-time-line-height)] min-w-12 shrink-0 items-center self-start"
      style={{
        '--graph-time-line-height': `${titleLineH}px`,
        '--graph-time-margin-top': `${titleYForRow(entry, rowHeight, chipHeight) - titleLineH / 2}px`,
      }}
    >
      <HoverTimeMenu time={commitTime} timeTone="subtle" open={menuOpen} className="min-w-12">
        {controlsMounted && (
          <CommitActionsMenu
            hash={entry.hash}
            shortHash={entry.shortHash}
            githubUrl={githubUrl}
            effectiveThreadId={effectiveThreadId}
            projectModeId={projectModeId}
            isStashTip={isStashTip}
            rebaseEvents={rebaseEvents}
            onSelectRebaseEvent={onSelectRebaseEvent}
            onOpenChange={setMenuOpen}
            triggerClassName="shrink-0"
            triggerVariant="muted-strong"
          />
        )}
      </HoverTimeMenu>
    </div>
  );
}

interface GraphCommitNodeProps extends Pick<
  GraphCommitRowProps,
  | 'entry'
  | 'laneCount'
  | 'gutterWidth'
  | 'graphViewportWidth'
  | 'graphScrollLeft'
  | 'rowHeight'
  | 'avatarUrl'
  | 'committerAvatarUrl'
  | 'forkedFromRefLabel'
  | 'parentLabel'
  | 'branchColorByLabel'
  | 'unpushed'
> {
  graphRow: GraphRow;
  nodeYFrac: number;
  hasDistinctCommitter: boolean;
  /** This commit is the tip of the open thread's branch. */
  highlighted: boolean;
  /** The row was hovered or focused: mount the node's tooltip. */
  controlsMounted: boolean;
}

/** The row's graph gutter, with the identity tooltip anchored on its avatar node. */
function GraphCommitNode({
  entry,
  graphRow,
  laneCount,
  gutterWidth,
  graphViewportWidth,
  graphScrollLeft,
  rowHeight,
  nodeYFrac,
  avatarUrl,
  committerAvatarUrl,
  hasDistinctCommitter,
  forkedFromRefLabel,
  parentLabel,
  branchColorByLabel,
  unpushed,
  highlighted,
  controlsMounted,
}: GraphCommitNodeProps) {
  const { nodeRadius, laneWidth } = useGraphMetrics();
  // Anchor the identity tooltip to the avatar node itself, not the whole
  // gutter — otherwise the tooltip centers over the (possibly wide)
  // multi-lane gutter and reads as detached from the avatar. The node
  // sits at `commitLane`'s center with GraphGutter's node radius,
  // so the trigger overlays it precisely.
  const nodeCenterX = graphRow.commitLane * laneWidth + laneWidth / 2;
  const nodeHitboxSize = 2 * nodeRadius;
  return (
    <div
      style={{ '--graph-viewport-width': `${graphViewportWidth}px` }}
      className="w-[var(--graph-viewport-width)] shrink-0 self-stretch overflow-hidden"
      // A wheel over the gutter scrolls the lanes (useGraphHorizontalScroll).
      data-graph-gutter=""
    >
      <div
        style={{
          '--graph-gutter-width': `${gutterWidth}px`,
          '--graph-scroll-left': `-${graphScrollLeft}px`,
        }}
        className="relative h-full w-[var(--graph-gutter-width)] [transform:translateX(var(--graph-scroll-left))]"
      >
        <GraphGutter
          row={graphRow}
          laneCount={laneCount}
          height={rowHeight}
          avatarUrl={avatarUrl}
          authorName={entry.author}
          distinctCommitter={hasDistinctCommitter}
          nodeYFrac={nodeYFrac}
          boundary={entry.boundary}
          highlighted={highlighted}
        />
        {controlsMounted && (
          <Tooltip>
            <TooltipTrigger asChild>
              <div
                aria-hidden
                className="absolute top-[var(--graph-node-hitbox-top)] left-[var(--graph-node-hitbox-left)] size-[var(--graph-node-hitbox-size)] -translate-x-1/2 -translate-y-1/2"
                style={{
                  '--graph-node-hitbox-left': `${nodeCenterX}px`,
                  '--graph-node-hitbox-top': `${nodeYFrac * rowHeight}px`,
                  '--graph-node-hitbox-size': `${nodeHitboxSize}px`,
                }}
              />
            </TooltipTrigger>
            <TooltipContent side="top">
              <GraphNodeTooltipContent
                entry={entry}
                avatarUrl={avatarUrl}
                committerAvatarUrl={committerAvatarUrl}
                hasDistinctCommitter={hasDistinctCommitter}
                forkedFromRefLabel={forkedFromRefLabel}
                parentLabel={parentLabel}
                branchColorByLabel={branchColorByLabel}
                unpushed={unpushed}
              />
            </TooltipContent>
          </Tooltip>
        )}
      </div>
    </div>
  );
}

type CommitRowRefs = ReturnType<typeof useCommitRowRefs>;

interface GraphCommitRefsLineProps extends Pick<
  GraphCommitRowProps,
  | 'branchSummaryByName'
  | 'branchUncommittedStats'
  | 'onSelectUncommittedBranch'
  | 'worktreeBranches'
  | 'searchQuery'
  | 'searchCaseSensitive'
  | 'threadBranch'
> {
  foldedRefs: CommitRowRefs['foldedRefs'];
  prOwner: CommitRowRefs['prOwner'];
  branchMenu: BranchMenuContext;
  /** The graph's project: its PR chips open funny's PR view. */
  prProjectId?: string;
  /** Height of one chip line. */
  color: string;
  /** The commit's sync stats, in the group after the first chip. */
  syncStats: GitStat[];
  /** The row was hovered or focused: mount each branch's menu. */
  controlsMounted: boolean;
}

/** What follows a chip on the refs line: diff stats, sync widget, PR badge, and branch ⋮ menu. */
function refLineTrailing(
  gitRef: CommitRowRefs['foldedRefs'][number],
  {
    foldedRefs,
    prOwner,
    prProjectId,
    syncStats,
    branchUncommittedStats,
    onSelectUncommittedBranch,
    branchMenu,
    controlsMounted,
  }: Pick<
    GraphCommitRefsLineProps,
    | 'foldedRefs'
    | 'prOwner'
    | 'prProjectId'
    | 'syncStats'
    | 'branchUncommittedStats'
    | 'onSelectUncommittedBranch'
    | 'branchMenu'
    | 'controlsMounted'
  >,
): ReactNode {
  const uncommitted =
    gitRef.kind === 'local' ? branchUncommittedStats?.get(gitRef.name) : undefined;
  const sync = gitRef === foldedRefs[0] ? syncStats : [];
  // Each pull request sits on the line of its branch, once: a folded
  // pair or two refs of one PR show it on the first.
  const pr = gitRef.pullRequest;
  const showPr = !!pr && prOwner.get(pullRequestKey(pr)) === gitRef;
  return (
    <>
      <GitStatGroup
        // The order of a thread's chip (`GitStatsChip`): PR, uncommitted, sync.
        stats={[
          {
            key: 'pr',
            node: showPr && (
              <PRBadge
                prNumber={pr.number}
                prState={pr.state}
                prUrl={pr.url}
                projectId={prProjectId}
                variant="plain"
                showExternalIcon={false}
                data-testid={`graph-pr-badge-${pr.number}`}
              />
            ),
          },
          {
            key: 'uncommitted',
            node: uncommitted && (
              <BranchUncommittedDiffStats
                stats={uncommitted}
                onSelectUncommittedBranch={onSelectUncommittedBranch}
              />
            ),
          },
          ...sync,
        ]}
        data-testid={`graph-ref-stats-${gitRef.name}`}
      />
      {/* Right end of the line, in the time column (see GraphCommitRefsLine's
          -mr-14), so every ⋮ lines up with the commit's own. */}
      <span className="ml-auto flex w-12 shrink-0 justify-center">
        {controlsMounted && <GraphRefBranchMenu gitRef={gitRef} context={branchMenu} />}
      </span>
    </>
  );
}

/** The branch/tag chips and PR badges on their own line above the commit title. */
function GraphCommitRefsLine({
  foldedRefs,
  prOwner,
  prProjectId,
  branchSummaryByName,
  branchUncommittedStats,
  onSelectUncommittedBranch,
  worktreeBranches,
  color,
  searchQuery,
  searchCaseSensitive,
  threadBranch,
  branchMenu,
  syncStats,
  controlsMounted,
}: GraphCommitRefsLineProps) {
  const chipHeight = useChipHeight();
  return (
    <div
      // -ml-3/pl-3: widen the clip box into the gap left of the chips so
      // the thread-branch marker (absolute, left of its chip) isn't cut.
      // -mr-14: reach over the row's time column (w-12 + the row's gap-2), where
      // each line's ⋮ sits under the commit's own.
      className="overflow-clip-ring -mr-14 mb-1.5 -ml-3 flex h-[var(--graph-refs-line-height)] min-w-0 shrink-0 cursor-default items-center pl-3"
      style={{
        '--graph-refs-line-height': `${
          foldedRefs.length * chipHeight + (foldedRefs.length - 1) * GRAPH_REF_CHIP_GAP_PX
        }px`,
      }}
      data-ref-lines=""
    >
      {/* Branches on a commit are siblings, not a hierarchy — render
          them as separate pills (`chips`) rather than connected powerline
          chevrons, which read as one continuous path when two branch tips
          share a commit. A folded local+remote pair is already ONE chip,
          so distinct chips here always mean distinct branches/tags. */}
      <GraphRefChips
        refs={foldedRefs}
        branchSummaryByName={branchSummaryByName}
        worktreeBranches={worktreeBranches}
        color={color}
        searchQuery={searchQuery}
        searchCaseSensitive={searchCaseSensitive}
        threadBranch={threadBranch}
        hasOwnClick={(gitRef) =>
          gitRef.kind === 'local' &&
          !!onSelectUncommittedBranch &&
          !!branchUncommittedStats?.has(gitRef.name)
        }
        onRefLineClick={(gitRef) => {
          const uncommitted =
            gitRef.kind === 'local' ? branchUncommittedStats?.get(gitRef.name) : undefined;
          if (uncommitted) onSelectUncommittedBranch?.(uncommitted);
        }}
        trailing={(gitRef) =>
          refLineTrailing(gitRef, {
            foldedRefs,
            prOwner,
            prProjectId,
            syncStats,
            branchUncommittedStats,
            onSelectUncommittedBranch,
            branchMenu,
            controlsMounted,
          })
        }
        onFocusBranch={branchMenu.onFocusBranch}
      />
    </div>
  );
}

/** Treat Enter / Space on a `role="button"` element as a click. */
function activateOnEnterOrSpace(e: KeyboardEvent<HTMLElement>, onActivate: () => void) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    onActivate();
  }
}

import { useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import {
  type BranchMenuContext,
  GraphRefBranchMenu,
} from '@/components/commit-graph/BranchActionsMenu';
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
} from '@/components/commit-graph/GraphCommitKindChip';
import {
  GraphCommitSyncMarkers,
  GraphCommitTime,
} from '@/components/commit-graph/GraphCommitMarkers';
import { GRAPH_NODE_RADIUS, GraphGutter, LANE_WIDTH } from '@/components/commit-graph/GraphGutter';
import { GraphNodeTooltipContent } from '@/components/commit-graph/GraphNodeTooltip';
import {
  GRAPH_REF_CHIP_GAP_PX,
  GRAPH_REF_CHIP_HEIGHT_PX,
  GraphRefChips,
  THREAD_BRANCH_MARKER_GAP_PX,
  THREAD_BRANCH_MARKER_WIDTH_PX,
  isThreadBranchRef,
} from '@/components/commit-graph/GraphRefChips';
import { DiffStats } from '@/components/DiffStats';
import { PRBadge } from '@/components/PRBadge';
import { HighlightText } from '@/components/ui/highlight-text';
import { HoverTimeMenu } from '@/components/ui/hover-time-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { BranchUncommittedStatsDTO, GitRebaseReflogEventDTO } from '@/lib/api/git';
import { useCachedAvatar } from '@/lib/avatar-cache';
import { type BranchCleanupContext, branchCleanupTargets } from '@/lib/branch-cleanup';
import { graphRefLeaderLineXRange } from '@/lib/commit-graph-layout';
import type { GraphRow } from '@/lib/git-graph-lanes';
import { githubCommitUrlForRemoteCommit } from '@/lib/github-url';
import { graphLanePastel } from '@/lib/graph-colors';
import {
  commitSyncActions,
  foldGraphRefs,
  type FoldedRef,
  type GraphBranchSummary,
  type GraphNodeParentLabel,
  pinThreadBranchFirst,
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
  onAfterAction: () => void;
  /** Opens the new-thread composer on a branch; null when there is no project. */
  onCreateThreadFromBranch: ((branch: string) => void) | null;
  /** Focuses the graph on a branch (it becomes the trunk on the first lane). */
  onFocusBranch?: (branch: string) => void;
  branchSummaryByName: ReadonlyMap<string, GraphBranchSummary>;
  /** Line stats of each local branch's unpushed commits, shown beside its chip. */
  branchUncommittedStats?: ReadonlyMap<string, BranchUncommittedStatsDTO>;
  /** Opens the uncommitted-changes dialog for a branch with dirty working-tree files. */
  onSelectUncommittedBranch?: (stats: BranchUncommittedStatsDTO) => void;
  /** Branches checked out in a linked worktree: their chip shows a worktree icon. */
  worktreeBranches?: ReadonlySet<string>;
  /** What the ⋮ menu needs to offer removing worktrees and deleting branches. */
  branchCleanupContext?: BranchCleanupContext | null;
  /** Reloads the graph and its checkouts after a worktree or branch is removed. */
  onAfterBranchCleanup?: () => void;
  branchActionInProgress: string | null;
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
  /** HEAD row with a dirty tree → draw the dashed stub up to the WIP node. */
  connectToWip: boolean;
  /** Active filter query — highlights matching substrings in the title & refs. */
  searchQuery: string;
  /** The search bar's Aa toggle: highlight only exact-case matches. */
  searchCaseSensitive?: boolean;
  /** Branch the open thread works on; its chip gets an arrow marker. */
  threadBranch: string | null;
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
  | 'connectToWip'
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
  threadBranch: string | null,
  branchSummaryByName: ReadonlyMap<string, GraphBranchSummary>,
  branchCleanupContext: BranchCleanupContext | null = null,
) {
  const foldedRefs = useMemo(
    // The open thread's branch goes first so its arrow runs straight along the
    // leader line; the order changes with the selected thread.
    () => pinThreadBranchFirst(foldGraphRefs(entry.refs, entry.headBranch), threadBranch),
    [entry.refs, entry.headBranch, threadBranch],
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
  // The menu's push / pull entries follow the branch card's rule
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
 * Straight horizontal line from a commit node to its branch/tag chip, so it's
 * unambiguous which node the powerline belongs to. Null when the node is
 * scrolled out of the gutter viewport.
 */
function RefLeaderLine({
  commitLane,
  graphScrollLeft,
  graphViewportWidth,
  y,
  color,
  emphasized,
}: {
  commitLane: number;
  graphScrollLeft: number;
  graphViewportWidth: number;
  y: number;
  color: string;
  /** The open thread's branch is on this leader line: draw it thicker. */
  emphasized: boolean;
}) {
  // px geometry from the row's padding-box origin (absolute inset-0).
  // Horizontal: pl-3 (12) + gutter + gap-2 (8) + info pl-1 (4).
  const avatarR = GRAPH_NODE_RADIUS;
  const nodeX = 12 + commitLane * LANE_WIDTH + LANE_WIDTH / 2 - graphScrollLeft;
  const chipLeftX = 12 + graphViewportWidth + 8 + 4;
  const leaderLine = graphRefLeaderLineXRange({
    nodeX,
    avatarR,
    graphViewportWidth,
    chipLeftX,
  });
  if (!leaderLine) return null;
  // With the thread's arrowhead in front of the chip, the line stops 1px inside
  // the head's base, so the head is the tip instead of the line running through it.
  const x2 = emphasized
    ? leaderLine.x2 - THREAD_BRANCH_MARKER_GAP_PX - THREAD_BRANCH_MARKER_WIDTH_PX + 1
    : leaderLine.x2;
  if (x2 <= leaderLine.x1) return null;
  return (
    <svg className="pointer-events-none absolute inset-0 overflow-visible" aria-hidden="true">
      <line
        x1={leaderLine.x1}
        y1={y}
        x2={x2}
        y2={y}
        stroke={color}
        strokeWidth={emphasized ? 3 : 1.6}
        strokeLinecap={emphasized ? 'butt' : 'round'}
      />
    </svg>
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
    onAfterAction,
    onCreateThreadFromBranch,
    onFocusBranch,
    branchSummaryByName,
    branchUncommittedStats,
    onSelectUncommittedBranch,
    worktreeBranches,
    branchCleanupContext,
    onAfterBranchCleanup,
    branchActionInProgress,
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
    connectToWip,
    searchQuery,
    searchCaseSensitive,
    threadBranch,
    transform,
    rowHeight,
    onSelect,
  }: GraphCommitRowProps = { ...shared, ...row };
  const { t } = useTranslation();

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
  const rowRefs = useCommitRowRefs(entry, threadBranch, branchSummaryByName, branchCleanupContext);
  const { foldedRefs } = rowRefs;
  // The commit's not pushed / not pulled widget. In a row with branch/tag
  // chips it sits beside the first chip, which is where the branch's own count
  // would be; otherwise it ends the title line.
  const syncMarkers = (
    <GraphCommitSyncMarkers
      unpushed={unpushed}
      unpulled={unpulled}
      unpushedCount={unpushedCount}
      unpulledCount={unpulledCount}
      shortHash={entry.shortHash}
      className={foldedRefs.length === 0 ? 'ml-auto' : undefined}
    />
  );

  const githubUrl = githubCommitUrlForRemoteCommit(githubBrowseBaseUrl, entry.hash, unpushed);

  // When the row carries a branch/tag powerline, raise the node to the chip's
  // vertical center so the leader line is a straight horizontal that exits the
  // side of the avatar (instead of an L from the row-centered node). The chip
  // sits in a GRAPH_REF_CHIP_HEIGHT_PX line above a 6px gap and the title; since the info
  // column is centered, derive its center from the same constants the row-height
  // math uses, so it scales with the font-size setting.
  // The chip line and title line get EXPLICIT heights below so this arithmetic
  // matches the rendered DOM exactly — otherwise line-height/padding rounding
  // leaves the leader line a couple px off the chip's true center.
  const hasRefs = foldedRefs.length > 0;
  const threadBranchOnLeader = !!foldedRefs[0] && isThreadBranchRef(foldedRefs[0], threadBranch);
  const titleLineH = Math.round(TITLE_PX * 1.5);
  const chipCenterY = nodeYForRow(entry, rowHeight);
  const nodeYFrac = hasRefs ? chipCenterY / rowHeight : 0.5;

  return (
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
          if (isFromInsideRow(e)) onSelect();
        }}
        onKeyDown={(e) => {
          if (isFromInsideRow(e)) activateOnEnterOrSpace(e, onSelect);
        }}
        className={cn(
          'group relative flex h-full w-full cursor-pointer items-center gap-2 overflow-hidden pl-3 pr-2 text-left transition-colors',
          selected ? 'bg-sidebar-accent text-sidebar-accent-foreground' : 'hover:bg-accent/50',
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
        {/* Leader line tying the branch/tag chip to its commit node, so it's
            unambiguous which node the powerline belongs to. The node is raised to
            the chip's level (see nodeYFrac), so this is a straight horizontal line
            exiting the side of the avatar, in the node's lane color. Drawn first so
            it sits behind the node disc and the chip. */}
        {hasRefs && graphRow && (
          <RefLeaderLine
            commitLane={graphRow.commitLane}
            graphScrollLeft={graphScrollLeft}
            graphViewportWidth={graphViewportWidth}
            y={chipCenterY}
            color={lanePastel}
            emphasized={threadBranchOnLeader}
          />
        )}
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
            connectToWip={connectToWip}
            forkedFromRefLabel={forkedFromRefLabel}
            parentLabel={parentLabel}
            branchColorByLabel={branchColorByLabel}
            unpushed={unpushed}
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
              githubBrowseBaseUrl={githubBrowseBaseUrl}
              branchActionInProgress={branchActionInProgress}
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
                onAfterAction,
                onAfterBranchCleanup,
              }}
              syncMarkers={syncMarkers}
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
            <GraphCommitKindChip entry={entry} githubBrowseBaseUrl={githubBrowseBaseUrl} />
            {foldedRefs.length === 0 && syncMarkers}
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
          onAfterAction={onAfterAction}
        />
      </div>
    </div>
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
  | 'onAfterAction'
> {
  /** The commit's page on GitHub, or null when it has none. */
  githubUrl: string | null;
  /** True when the commit is the tip of `refs/stash`. */
  isStashTip: boolean;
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
  onAfterAction,
}: GraphCommitRowActionsProps) {
  // Keep the kebab pinned (and the time hidden) while its dropdown is open.
  const [menuOpen, setMenuOpen] = useState(false);
  const commitTime = useMemo(
    () => <GraphCommitTime committedAt={entry.committedAt} />,
    [entry.committedAt],
  );
  const titleLineH = Math.round(TITLE_PX * 1.5);
  return (
    // Aligned with the title line, not the row's middle: in a row with
    // branch/tag chips the middle is the chip line.
    <div
      className="mt-[var(--graph-time-margin-top)] flex h-[var(--graph-time-line-height)] min-w-12 shrink-0 items-center self-start"
      style={{
        '--graph-time-line-height': `${titleLineH}px`,
        '--graph-time-margin-top': `${titleYForRow(entry, rowHeight) - titleLineH / 2}px`,
      }}
    >
      <HoverTimeMenu time={commitTime} timeTone="subtle" open={menuOpen} className="min-w-12">
        <CommitActionsMenu
          hash={entry.hash}
          shortHash={entry.shortHash}
          githubUrl={githubUrl}
          effectiveThreadId={effectiveThreadId}
          projectModeId={projectModeId}
          isStashTip={isStashTip}
          rebaseEvents={rebaseEvents}
          onSelectRebaseEvent={onSelectRebaseEvent}
          onAfterAction={onAfterAction}
          onOpenChange={setMenuOpen}
          triggerClassName="shrink-0"
          triggerVariant="muted-strong"
        />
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
  | 'connectToWip'
  | 'forkedFromRefLabel'
  | 'parentLabel'
  | 'branchColorByLabel'
  | 'unpushed'
> {
  graphRow: GraphRow;
  nodeYFrac: number;
  hasDistinctCommitter: boolean;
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
  connectToWip,
  forkedFromRefLabel,
  parentLabel,
  branchColorByLabel,
  unpushed,
}: GraphCommitNodeProps) {
  // Anchor the identity tooltip to the avatar node itself, not the whole
  // gutter — otherwise the tooltip centers over the (possibly wide)
  // multi-lane gutter and reads as detached from the avatar. The node
  // sits at `commitLane`'s center with GraphGutter's fixed node radius,
  // so the trigger overlays it precisely.
  const nodeCenterX = graphRow.commitLane * LANE_WIDTH + LANE_WIDTH / 2;
  const nodeHitboxSize = 2 * GRAPH_NODE_RADIUS;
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
          connectUp={connectToWip}
          nodeYFrac={nodeYFrac}
          boundary={entry.boundary}
        />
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
  | 'githubBrowseBaseUrl'
  | 'branchActionInProgress'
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
  /** The commit's sync widget, drawn after the first chip. */
  syncMarkers: ReactNode;
}

/** The last folder of a path, either separator. */
function folderName(path: string): string {
  return path.split(/[\\/]/).findLast(Boolean) ?? path;
}

/**
 * The files and lines not committed yet where a branch is checked out, beside
 * its chip. A click opens the uncommitted-changes dialog for that branch,
 * never the commit row: every ref line of a commit is inside that row, so
 * the row's click opened the same commit for whichever branch was clicked.
 */
function BranchUncommittedDiffStats({
  stats,
  onSelectUncommittedBranch,
}: {
  stats: BranchUncommittedStatsDTO;
  onSelectUncommittedBranch?: (stats: BranchUncommittedStatsDTO) => void;
}) {
  const { t } = useTranslation();
  const clickable = !!onSelectUncommittedBranch;
  const where = stats.isCurrent
    ? t('graph.thisCheckout', 'this checkout')
    : folderName(stats.worktreePath);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className={cn(
            'focus-visible:ring-ring/70 inline-flex shrink-0 items-center rounded-full outline-hidden focus-visible:ring-1',
            clickable ? 'cursor-pointer' : 'cursor-default',
          )}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            onSelectUncommittedBranch?.(stats);
          }}
          data-testid={`graph-branch-uncommitted-stats-${stats.branch}`}
        >
          <DiffStats
            linesAdded={stats.linesAdded}
            linesDeleted={stats.linesDeleted}
            dirtyFileCount={stats.filesChanged}
          />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">
        {t('graph.branchUncommittedStats', {
          count: stats.filesChanged,
          added: stats.linesAdded,
          deleted: stats.linesDeleted,
          where,
          defaultValue: `Uncommitted: {{count}} files, +{{added}} −{{deleted}} in {{where}}`,
        })}
      </TooltipContent>
    </Tooltip>
  );
}

/** What follows a chip on the refs line: diff stats, sync widget, PR badge, and branch ⋮ menu. */
function refLineTrailing(
  gitRef: CommitRowRefs['foldedRefs'][number],
  {
    foldedRefs,
    prOwner,
    prProjectId,
    syncMarkers,
    branchUncommittedStats,
    onSelectUncommittedBranch,
    branchMenu,
  }: Pick<
    GraphCommitRefsLineProps,
    | 'foldedRefs'
    | 'prOwner'
    | 'prProjectId'
    | 'syncMarkers'
    | 'branchUncommittedStats'
    | 'onSelectUncommittedBranch'
    | 'branchMenu'
  >,
): ReactNode {
  const uncommitted =
    gitRef.kind === 'local' ? branchUncommittedStats?.get(gitRef.name) : undefined;
  const sync = gitRef === foldedRefs[0] ? syncMarkers : null;
  // Each pull request sits on the line of its branch, once: a folded
  // pair or two refs of one PR show it on the first.
  const pr = gitRef.pullRequest;
  const showPr = !!pr && prOwner.get(pullRequestKey(pr)) === gitRef;
  return (
    <>
      {uncommitted ? (
        <BranchUncommittedDiffStats
          stats={uncommitted}
          onSelectUncommittedBranch={onSelectUncommittedBranch}
        />
      ) : null}
      {sync}
      {showPr && (
        <PRBadge
          prNumber={pr.number}
          prState={pr.state}
          prUrl={pr.url}
          projectId={prProjectId}
          // The same PR chip as the factory board cards (`FactoryRunCard`).
          variant="chip"
          className="shrink-0"
          data-testid={`graph-pr-badge-${pr.number}`}
        />
      )}
      {/* Right end of the line, in the time column (see GraphCommitRefsLine's
          -mr-14), so every ⋮ lines up with the commit's own. */}
      <span className="ml-auto flex w-12 shrink-0 justify-center">
        <GraphRefBranchMenu gitRef={gitRef} context={branchMenu} />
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
  githubBrowseBaseUrl,
  branchActionInProgress,
  color,
  searchQuery,
  searchCaseSensitive,
  threadBranch,
  branchMenu,
  syncMarkers,
}: GraphCommitRefsLineProps) {
  return (
    <div
      // -ml-3/pl-3: widen the clip box into the gap left of the chips so
      // the thread-branch marker (absolute, left of its chip) isn't cut.
      // -mr-14: reach over the row's time column (w-12 + the row's gap-2), where
      // each line's ⋮ sits under the commit's own.
      className="-mr-14 mb-1.5 -ml-3 flex h-[var(--graph-refs-line-height)] min-w-0 shrink-0 items-center overflow-hidden pl-3"
      style={{
        '--graph-refs-line-height': `${
          foldedRefs.length * GRAPH_REF_CHIP_HEIGHT_PX +
          (foldedRefs.length - 1) * GRAPH_REF_CHIP_GAP_PX
        }px`,
      }}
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
        githubBrowseBaseUrl={githubBrowseBaseUrl}
        actionInProgress={branchActionInProgress}
        color={color}
        searchQuery={searchQuery}
        searchCaseSensitive={searchCaseSensitive}
        threadBranch={threadBranch}
        onRefLineClick={(gitRef) => {
          const uncommitted =
            gitRef.kind === 'local' ? branchUncommittedStats?.get(gitRef.name) : undefined;
          if (uncommitted && onSelectUncommittedBranch) {
            onSelectUncommittedBranch(uncommitted);
            return true;
          }
          return false;
        }}
        trailing={(gitRef) =>
          refLineTrailing(gitRef, {
            foldedRefs,
            prOwner,
            prProjectId,
            syncMarkers,
            branchUncommittedStats,
            onSelectUncommittedBranch,
            branchMenu,
          })
        }
        onFocusBranch={branchMenu.onFocusBranch}
        onPushBranch={branchMenu.onPushBranch}
        onPullCurrentBranch={branchMenu.onPullCurrentBranch}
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

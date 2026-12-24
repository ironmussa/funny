import type { Thread, GitStatusInfo } from '@funny/shared';
import { Cloud, Folder, FolderGit2, GitBranch, type LucideIcon } from 'lucide-react';
import { useMemo, type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { DiffStats } from '@/components/DiffStats';
import { PRBadge } from '@/components/PRBadge';
import {
  PowerlineBar,
  type PowerlineBarProps,
  type PowerlineSegmentData,
} from '@/components/ui/powerline-bar';
import { colorFromName, darkenHex } from '@/components/ui/project-chip';
import { hasOwnCheckout, isDoneThread, runsInSandbox } from '@/lib/thread-variant';
import { cn, resolveThreadBranch } from '@/lib/utils';

export interface ThreadPowerlineProps {
  thread: Thread;
  /** Project display name — segment is omitted when empty/undefined */
  projectName?: string;
  /** Project hex color — falls back to colorFromName(projectName) */
  projectColor?: string;
  /** Tooltip for the project segment (e.g. the full path) */
  projectTooltip?: string;
  /**
   * Makes the project segment open a menu (the prompt's footer: open the
   * folder, open the repository on GitHub). Receives the segment's button.
   */
  renderProjectMenu?: (trigger: ReactElement) => ReactNode;
  /** Git status for DiffStats chip — omit to hide */
  gitStatus?: GitStatusInfo;
  /** Render the DiffStats chip (default true). The sidebar shows a git-state icon instead. */
  showDiffStats?: boolean;
  /**
   * Makes the DiffStats chip a button (the prompt's footer opens the thread's
   * uncommitted changes, as the History graph's chip does).
   */
  onDiffClick?: () => void;
  /** Render the PR badge (default true). The sidebar shows it on the title row instead. */
  showPRBadge?: boolean;
  /** data-testid for the PR badge (kept explicit so callers can preserve stable selectors) */
  prBadgeTestId?: string;
  /** Powerline visual style — forwarded to PowerlineBar */
  variant?: PowerlineBarProps['variant'];
  /** Show hover tooltips on the segments (default true). Off in the sidebar. */
  showTooltips?: boolean;
  /** Additional className for the outer wrapper */
  className?: string;
  /** A list filter's query: the matching part of each segment is marked. */
  query?: string;
  /**
   * One chip with the project's name, whose icon says where the thread works:
   * the project folder (local), a worktree, or the cloud (sandbox). The branch is not
   * named: the list rows show it nowhere else, and the git chip's arrows say
   * whether it is pushed.
   */
  compact?: boolean;
  /**
   * Mark the thread's worktree (default true): the compact chip's worktree icon,
   * the full powerline's worktree segment. Off where the worktree is named
   * beside the row (the worktrees list): the project folder alone then.
   */
  worktreeIcon?: boolean;
  /**
   * Leave out the branch of a thread that works in the project's own checkout
   * (default false): in the sidebar it is the same on every local thread.
   */
  ownBranchOnly?: boolean;
  'data-testid'?: string;
}

/**
 * Unified powerline bar for a thread: project → branch + DiffStats. A local
 * thread shows its branch with a branch icon; a worktree thread shows its own
 * branch with a worktree icon, and names the base branch and the worktree's
 * directory only in the tooltip (the branch is what a PR, a push and the
 * boards name; the directory is a local detail).
 *
 * Replaces inline powerline segment construction across Sidebar, KanbanView,
 * LiveColumnsView, AllThreadsView, and ThreadPickerDialog.
 */
export function ThreadPowerline({
  thread,
  projectName,
  projectColor,
  projectTooltip,
  renderProjectMenu,
  gitStatus,
  showDiffStats = true,
  onDiffClick,
  prBadgeTestId,
  variant,
  showTooltips = true,
  className,
  query,
  compact = false,
  worktreeIcon,
  ownBranchOnly,
  ...props
}: ThreadPowerlineProps) {
  const { t } = useTranslation();
  const { isWorktree, branchName, showBaseBranch, worktreeBranchLabel, worktreePathShort } =
    resolveBranchLabels(thread, ownBranchOnly);

  const rawColor = segmentColor(projectColor, projectName);

  const inSandbox = runsInSandbox(thread);

  const segments = useMemo<PowerlineSegmentData[]>(
    () =>
      compact
        ? compactSegments({
            projectName,
            inSandbox,
            isWorktree,
            worktreeIcon,
            branch: (isWorktree && worktreeBranchLabel) || branchName || '',
            color: rawColor,
            t,
          })
        : fullSegments({
            projectName,
            projectTooltip,
            renderProjectMenu,
            inSandbox,
            branchName,
            showBaseBranch,
            isWorktree,
            worktreeBranchLabel,
            worktreePathShort,
            worktreeIcon,
            rawColor,
            t,
          }),
    [
      compact,
      worktreeIcon,
      projectName,
      inSandbox,
      rawColor,
      projectTooltip,
      renderProjectMenu,
      branchName,
      isWorktree,
      showBaseBranch,
      worktreeBranchLabel,
      worktreePathShort,
      t,
    ],
  );

  const diffStatus = showDiffStats && hasVisibleDiffStats(gitStatus) ? gitStatus : undefined;

  const prStatus = prBadgeStatus(gitStatus, props.showPRBadge);

  if (segments.length === 0 && !diffStatus && !prStatus) return null;

  return (
    <div className={cn('flex min-w-0 items-center gap-1.5', className)}>
      <PowerlineDim done={isDoneThread(thread)} missing={gitStatus?.worktreeMissing}>
        <ThreadSegments
          segments={segments}
          variant={compact ? 'chips' : variant}
          tooltips={showTooltips}
          query={query}
          data-testid={props['data-testid']}
        />
      </PowerlineDim>
      {diffStatus && (
        <PowerlineDiffStats
          gitStatus={diffStatus}
          onClick={onDiffClick}
          powerlineTestId={props['data-testid']}
        />
      )}
      {prStatus && (
        <PRBadge
          prNumber={prStatus.prNumber!}
          prState={prStatus.prState ?? 'OPEN'}
          prUrl={prStatus.prUrl}
          projectId={thread.projectId || undefined}
          data-testid={prBadgeTestId}
        />
      )}
    </div>
  );
}

/** The project's color, else one derived from its name, else a neutral gray. */
function segmentColor(projectColor: string | undefined, projectName: string | undefined) {
  return projectColor || (projectName ? colorFromName(projectName) : '#52525b');
}

/** The uncommitted changes chip; a button when it opens them. */
function PowerlineDiffStats({
  gitStatus,
  onClick,
  powerlineTestId,
}: {
  gitStatus: GitStatusInfo;
  onClick?: () => void;
  powerlineTestId?: string;
}) {
  const { t } = useTranslation();
  const chip = (
    <DiffStats
      linesAdded={gitStatus.linesAdded}
      linesDeleted={gitStatus.linesDeleted}
      dirtyFileCount={gitStatus.dirtyFileCount}
    />
  );
  if (!onClick) return chip;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={t('graph.uncommittedChangesTitle', 'Uncommitted changes')}
      className="focus-ring-outset inline-flex shrink-0 cursor-pointer items-center rounded-full"
      data-testid={powerlineTestId && `${powerlineTestId}-diff`}
    >
      {chip}
    </button>
  );
}

/**
 * The branch segments are dimmed for a thread moved to Done, for as long as it
 * stays there, and for one whose worktree checkout is gone
 * (missing-worktree-state), whose counts (all zero) are not shown. A done
 * thread's worktree may be removed with the move: that is not reported.
 * (Regression: the dim came only from the missing worktree, so a done thread
 * dimmed while its worktree was being removed and went back to normal once
 * the row stopped naming it.)
 */
function PowerlineDim({
  done,
  missing,
  children,
}: {
  done: boolean;
  missing?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  if (!done && !missing) return children;
  return (
    <span
      className="flex min-w-0 items-center opacity-50"
      data-thread-done={done || undefined}
      data-worktree-missing={(missing && !done) || undefined}
    >
      {children}
      {!done && <span className="sr-only">{t('missingWorktree.chip')}</span>}
    </span>
  );
}

type Translate = (key: string, values?: Record<string, string>) => string;

/** The compact powerline: one chip with the project, when there is one. */
function compactSegments(
  p: Omit<Parameters<typeof checkoutChipSegment>[0], 'projectName'> & { projectName?: string },
): PowerlineSegmentData[] {
  return p.projectName ? [checkoutChipSegment({ ...p, projectName: p.projectName })] : [];
}

/** The full powerline: project → branch → worktree branch, each when it applies. */
function fullSegments(p: {
  projectName?: string;
  projectTooltip?: string;
  renderProjectMenu?: (trigger: ReactElement) => ReactNode;
  inSandbox: boolean;
  branchName?: string;
  showBaseBranch: boolean;
  isWorktree: boolean;
  worktreeBranchLabel?: string;
  worktreePathShort: string;
  /** Off where the lister names the worktree itself: its segment is not repeated. */
  worktreeIcon?: boolean;
  rawColor: string;
  t: Translate;
}): PowerlineSegmentData[] {
  const baseColor = darkenHex(p.rawColor, 0.1);
  const branchColor = darkenHex(p.rawColor, 0.2);
  const worktreeColor = darkenHex(p.rawColor, 0.3);
  const segs: PowerlineSegmentData[] = [];
  if (p.projectName) {
    segs.push(
      projectSegment({
        projectName: p.projectName,
        projectTooltip: p.projectTooltip,
        renderProjectMenu: p.renderProjectMenu,
        inSandbox: p.inSandbox,
        color: baseColor,
        iconColor: p.rawColor,
        t: p.t,
      }),
    );
  }
  if (p.branchName && p.showBaseBranch) {
    segs.push(
      branchSegment({
        branchName: p.branchName,
        isWorktree: p.isWorktree,
        icon: branchIcon(p, GitBranch),
        color: p.projectName ? branchColor : baseColor,
        t: p.t,
      }),
    );
  }
  if (p.isWorktree && p.worktreeBranchLabel && p.worktreeIcon !== false) {
    segs.push(
      worktreeSegment({
        branch: p.worktreeBranchLabel,
        branchName: p.branchName,
        path: p.worktreePathShort,
        icon: branchIcon(p, FolderGit2),
        color: p.projectName ? worktreeColor : branchColor,
        t: p.t,
      }),
    );
  }
  return segs;
}

/** With no project segment to carry the cloud, a sandbox thread's branch does. */
function branchIcon(p: { projectName?: string; inSandbox: boolean }, icon: LucideIcon) {
  return p.inSandbox && !p.projectName ? Cloud : icon;
}

function branchSegment(p: {
  branchName: string;
  isWorktree: boolean;
  icon: LucideIcon;
  color: string;
  t: Translate;
}): PowerlineSegmentData {
  const key = p.isWorktree ? 'powerline.tooltipBaseBranch' : 'powerline.tooltipLocalBranch';
  return {
    key: 'branch',
    icon: p.icon,
    label: p.branchName,
    color: p.color,
    tooltip: p.t(key, { branch: p.branchName }),
  };
}

function worktreeSegment(p: {
  branch: string;
  branchName?: string;
  path: string;
  icon: LucideIcon;
  color: string;
  t: Translate;
}): PowerlineSegmentData {
  return {
    key: 'worktree-branch',
    icon: p.icon,
    label: p.branch,
    color: p.color,
    tooltip: worktreeSegmentTooltip({
      branch: p.branch,
      base: p.branchName && p.branchName !== p.branch ? p.branchName : '',
      path: p.path,
      t: p.t,
    }),
  };
}

/**
 * The project segment. A sandbox thread runs in the cloud, on a clone of the
 * project: it says so instead of showing the local folder and its path.
 */
function projectSegment(p: {
  projectName: string;
  projectTooltip?: string;
  renderProjectMenu?: (trigger: ReactElement) => ReactNode;
  inSandbox: boolean;
  color: string;
  iconColor: string;
  t: (key: string, values?: Record<string, string>) => string;
}): PowerlineSegmentData {
  const localLabel = p.projectTooltip || p.projectName;
  return {
    key: 'project',
    icon: p.inSandbox ? Cloud : Folder,
    label: p.projectName,
    color: p.color,
    iconColor: p.iconColor,
    tooltip: p.inSandbox ? p.t('powerline.tooltipSandbox', { project: p.projectName }) : localLabel,
    renderTrigger: p.renderProjectMenu,
    keepLabel: true,
  };
}

/**
 * The compact chip: the project's name, with an icon for where the thread
 * works (cloud sandbox, worktree or the local project folder). Its tooltip names the branch.
 */
function checkoutChipSegment(p: {
  projectName: string;
  inSandbox: boolean;
  isWorktree: boolean;
  /** The icon marks a worktree; off where the worktree is named apart. */
  worktreeIcon?: boolean;
  branch: string;
  color: string;
  t: (key: string, values?: Record<string, string>) => string;
}): PowerlineSegmentData {
  return {
    key: 'project',
    icon: checkoutIcon(p),
    label: p.projectName,
    color: p.color,
    tooltip: checkoutTooltip(p),
  };
}

function checkoutIcon(p: { inSandbox: boolean; isWorktree: boolean; worktreeIcon?: boolean }) {
  if (p.inSandbox) return Cloud;
  return p.isWorktree && p.worktreeIcon !== false ? FolderGit2 : Folder;
}

function checkoutTooltip(p: {
  projectName: string;
  inSandbox: boolean;
  isWorktree: boolean;
  branch: string;
  t: (key: string, values?: Record<string, string>) => string;
}): string {
  if (p.inSandbox) return p.t('powerline.tooltipSandbox', { project: p.projectName });
  if (!p.branch) return p.projectName;
  const key = p.isWorktree ? 'powerline.tooltipWorktree' : 'powerline.tooltipLocalBranch';
  return p.t(key, { branch: p.branch });
}

/**
 * The worktree segment's tooltip: its branch, the base branch it came from and
 * the worktree's directory, each when known.
 */
function worktreeSegmentTooltip(p: {
  branch: string;
  base: string;
  path: string;
  t: (key: string, values?: Record<string, string>) => string;
}): string {
  const head = p.t('powerline.tooltipWorktree', { branch: p.branch });
  const from = p.base ? ` ${p.t('powerline.tooltipFromBase', { branch: p.base })}` : '';
  return p.path ? `${head}${from} — ${p.path}` : `${head}${from}`;
}

/** The git status to badge a PR for: only when the badge is wanted and the status carries a PR. */
function prBadgeStatus(
  gitStatus: GitStatusInfo | undefined,
  show = true,
): GitStatusInfo | undefined {
  return show && gitStatus?.prNumber ? gitStatus : undefined;
}

/** The last part of a path; empty for no path. */
function directoryName(path: string): string {
  return path.split('/').filter(Boolean).pop() ?? path;
}

/** Branch, worktree-branch and worktree-directory labels shown in the powerline. */
function resolveBranchLabels(thread: Thread, ownBranchOnly = false) {
  const isWorktree = thread.mode === 'worktree';
  const effectiveBranch = resolveThreadBranch(thread);
  const branchName =
    isWorktree && thread.baseBranch ? thread.baseBranch : effectiveBranch || thread.baseBranch;
  const worktreeBranchLabel = isWorktree ? (effectiveBranch ?? '') : '';
  const hidesBranch = ownBranchOnly && !hasOwnCheckout(thread);
  return {
    isWorktree,
    branchName,
    // A worktree thread shows its own branch; the base branch goes in that
    // segment's tooltip. Only a worktree with no branch yet shows the base.
    showBaseBranch: !hidesBranch && !worktreeBranchLabel,
    worktreeBranchLabel,
    worktreePathShort: directoryName(thread.worktreePath ?? ''),
  };
}

function hasVisibleDiffStats(gitStatus: GitStatusInfo | undefined): gitStatus is GitStatusInfo {
  if (!gitStatus || gitStatus.state === 'clean') return false;
  return gitStatus.linesAdded > 0 || gitStatus.linesDeleted > 0 || gitStatus.dirtyFileCount > 0;
}

/** The thread's segments (project, branch), at the size of the chips beside them. */
function ThreadSegments({
  segments,
  ...rest
}: Pick<PowerlineBarProps, 'segments' | 'variant' | 'tooltips' | 'query'> & {
  'data-testid'?: string;
}) {
  if (segments.length === 0) return null;
  return <PowerlineBar segments={segments} size="sm" className="min-w-0 shrink" {...rest} />;
}

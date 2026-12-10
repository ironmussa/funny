import type { Thread, GitStatusInfo } from '@funny/shared';
import { Cloud, Folder, FolderGit2, GitBranch } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { DiffStats } from '@/components/DiffStats';
import { PRBadge } from '@/components/PRBadge';
import {
  PowerlineBar,
  type PowerlineBarProps,
  type PowerlineSegmentData,
} from '@/components/ui/powerline-bar';
import { colorFromName, darkenHex } from '@/components/ui/project-chip';
import { runsInSandbox } from '@/lib/thread-variant';
import { cn, resolveThreadBranch } from '@/lib/utils';

export interface ThreadPowerlineProps {
  thread: Thread;
  /** Project display name — segment is omitted when empty/undefined */
  projectName?: string;
  /** Project hex color — falls back to colorFromName(projectName) */
  projectColor?: string;
  /** Tooltip for the project segment (e.g. the full path) */
  projectTooltip?: string;
  /** Git status for DiffStats chip — omit to hide */
  gitStatus?: GitStatusInfo;
  /** Render the DiffStats chip (default true). The sidebar shows a git-state icon instead. */
  showDiffStats?: boolean;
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
  gitStatus,
  showDiffStats = true,
  prBadgeTestId,
  variant,
  showTooltips = true,
  className,
  query,
  compact = false,
  ...props
}: ThreadPowerlineProps) {
  const { t } = useTranslation();
  const { isWorktree, branchName, worktreeBranchLabel, worktreePathShort } =
    resolveBranchLabels(thread);

  const rawColor = projectColor || (projectName ? colorFromName(projectName) : '#52525b');
  const baseColor = darkenHex(rawColor, 0.1);
  const branchColor = darkenHex(rawColor, 0.2);
  const worktreeColor = darkenHex(rawColor, 0.3);

  // A worktree thread shows its own branch; the base branch goes in that
  // segment's tooltip. Only a worktree with no branch yet shows the base.
  const showBaseBranch = !isWorktree || !worktreeBranchLabel;
  const inSandbox = runsInSandbox(thread);

  const segments = useMemo<PowerlineSegmentData[]>(() => {
    const segs: PowerlineSegmentData[] = [];
    if (compact) {
      if (!projectName) return segs;
      segs.push(
        checkoutChipSegment({
          projectName,
          inSandbox,
          isWorktree,
          branch: (isWorktree && worktreeBranchLabel) || branchName || '',
          color: rawColor,
          t,
        }),
      );
      return segs;
    }
    if (projectName) {
      segs.push(
        projectSegment({
          projectName,
          projectTooltip,
          inSandbox,
          color: baseColor,
          iconColor: rawColor,
          t,
        }),
      );
    }
    if (branchName && showBaseBranch) {
      const branchTooltip = isWorktree
        ? t('powerline.tooltipBaseBranch', { branch: branchName })
        : t('powerline.tooltipLocalBranch', { branch: branchName });
      segs.push({
        key: 'branch',
        icon: GitBranch,
        label: branchName,
        color: projectName ? branchColor : baseColor,
        tooltip: branchTooltip,
      });
    }
    if (isWorktree && worktreeBranchLabel) {
      const worktreeTooltip = worktreeSegmentTooltip({
        branch: worktreeBranchLabel,
        base: branchName && branchName !== worktreeBranchLabel ? branchName : '',
        path: worktreePathShort,
        t,
      });
      segs.push({
        key: 'worktree-branch',
        icon: FolderGit2,
        label: worktreeBranchLabel,
        color: projectName ? worktreeColor : branchColor,
        tooltip: worktreeTooltip,
      });
    }
    return segs;
  }, [
    compact,
    projectName,
    inSandbox,
    baseColor,
    rawColor,
    projectTooltip,
    branchName,
    branchColor,
    isWorktree,
    showBaseBranch,
    worktreeBranchLabel,
    worktreeColor,
    worktreePathShort,
    t,
  ]);

  const diffStatus = showDiffStats && hasVisibleDiffStats(gitStatus) ? gitStatus : undefined;

  const prStatus = prBadgeStatus(gitStatus, props.showPRBadge);

  if (segments.length === 0 && !diffStatus && !prStatus) return null;

  return (
    <div className={cn('flex min-w-0 items-center gap-1.5', className)}>
      <ThreadSegments
        segments={segments}
        variant={compact ? 'chips' : variant}
        tooltips={showTooltips}
        query={query}
        data-testid={props['data-testid']}
      />
      {diffStatus && (
        <DiffStats
          linesAdded={diffStatus.linesAdded}
          linesDeleted={diffStatus.linesDeleted}
          dirtyFileCount={diffStatus.dirtyFileCount}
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

/**
 * The project segment. A sandbox thread runs in the cloud, on a clone of the
 * project: it says so instead of showing the local folder and its path.
 */
function projectSegment(p: {
  projectName: string;
  projectTooltip?: string;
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

function checkoutIcon(p: { inSandbox: boolean; isWorktree: boolean }) {
  if (p.inSandbox) return Cloud;
  return p.isWorktree ? FolderGit2 : Folder;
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

/** Branch, worktree-branch and worktree-directory labels shown in the powerline. */
function resolveBranchLabels(thread: Thread) {
  const isWorktree = thread.mode === 'worktree';
  const effectiveBranch = resolveThreadBranch(thread);
  const branchName =
    isWorktree && thread.baseBranch ? thread.baseBranch : effectiveBranch || thread.baseBranch;
  const worktreePath = thread.worktreePath ?? '';
  return {
    isWorktree,
    branchName,
    worktreeBranchLabel: isWorktree ? (effectiveBranch ?? '') : '',
    worktreePathShort: worktreePath
      ? worktreePath.split('/').filter(Boolean).pop() || worktreePath
      : '',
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

import type { Thread, GitStatusInfo } from '@funny/shared';
import { Cloud, Folder, GitBranch } from 'lucide-react';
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
  /** DiffStats size variant */
  diffStatsSize?: 'sm' | 'xs' | 'xxs';
  /**
   * Segment size, forwarded to PowerlineBar (default `sm`). The prompt footer
   * uses `md`, the height and font of the context widget beside it, so the row
   * does not grow when that widget appears.
   */
  size?: PowerlineBarProps['size'];
  /** Render the PR badge (default true). The sidebar shows it on the title row instead. */
  showPRBadge?: boolean;
  /** data-testid for the PR badge (kept explicit so callers can preserve stable selectors) */
  prBadgeTestId?: string;
  /** Powerline visual style — forwarded to PowerlineBar */
  variant?: PowerlineBarProps['variant'];
  /**
   * When true, each segment is click-to-copy: hovering swaps its icon for a copy
   * glyph and clicking copies the segment's value (project → full path, branch →
   * branch name, worktree → worktree path). Off by default so segments stay
   * passive inside clickable rows (sidebar, kanban).
   */
  copyable?: boolean;
  /** Show hover tooltips on the segments (default true). Off in the sidebar. */
  showTooltips?: boolean;
  /** Additional className for the outer wrapper */
  className?: string;
  /**
   * When set, the DiffStats chip becomes a button that fires this on click
   * (e.g. open the review pane from the prompt footer). Omit to keep it passive.
   */
  onDiffStatsClick?: () => void;
  /** A list filter's query: the matching part of each segment is marked. */
  query?: string;
  'data-testid'?: string;
}

/**
 * Unified powerline bar for a thread: project → baseBranch → worktree branch + DiffStats.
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
  diffStatsSize = 'xs',
  size,
  prBadgeTestId,
  variant,
  copyable = false,
  showTooltips = true,
  className,
  onDiffStatsClick,
  query,
  ...props
}: ThreadPowerlineProps) {
  const { t } = useTranslation();
  const { isWorktree, branchName, worktreeBranchLabel, worktreePath, worktreePathShort } =
    resolveBranchLabels(thread);

  const rawColor = projectColor || (projectName ? colorFromName(projectName) : '#52525b');
  const baseColor = darkenHex(rawColor, 0.1);
  const branchColor = darkenHex(rawColor, 0.2);
  const worktreeColor = darkenHex(rawColor, 0.3);

  // For a worktree thread the base-branch segment is redundant when it holds the
  // same value as the worktree branch (e.g. ingested threads default baseBranch to
  // branch). Drop it so we don't render two identical segments.
  const showBaseBranch = !isWorktree || branchName !== worktreeBranchLabel;
  const inSandbox = runsInSandbox(thread);

  const segments = useMemo<PowerlineSegmentData[]>(() => {
    const segs: PowerlineSegmentData[] = [];
    if (projectName) {
      segs.push(
        projectSegment({ projectName, projectTooltip, inSandbox, color: baseColor, copyable, t }),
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
        copyValue: copyable ? branchName : undefined,
      });
    }
    if (isWorktree && worktreeBranchLabel) {
      const worktreeTooltip = worktreePathShort
        ? t('powerline.tooltipWorktreeWithPath', {
            branch: worktreeBranchLabel,
            path: worktreePathShort,
          })
        : t('powerline.tooltipWorktree', { branch: worktreeBranchLabel });
      segs.push({
        key: 'worktree-branch',
        icon: Folder,
        label: worktreeBranchLabel,
        color: projectName ? worktreeColor : branchColor,
        tooltip: worktreeTooltip,
        // Copy the full worktree path when available, else the branch label.
        copyValue: copyable ? worktreePath || worktreeBranchLabel : undefined,
      });
    }
    return segs;
  }, [
    projectName,
    inSandbox,
    baseColor,
    projectTooltip,
    branchName,
    branchColor,
    isWorktree,
    showBaseBranch,
    worktreeBranchLabel,
    worktreeColor,
    worktreePath,
    worktreePathShort,
    copyable,
    t,
  ]);

  const diffStatus = showDiffStats && hasVisibleDiffStats(gitStatus) ? gitStatus : undefined;

  const prStatus = prBadgeStatus(gitStatus, props.showPRBadge);

  if (segments.length === 0 && !diffStatus && !prStatus) return null;

  return (
    <div className={cn('flex min-w-0 items-center gap-1.5', className)}>
      <ThreadSegments
        segments={segments}
        size={size}
        variant={variant}
        tooltips={showTooltips}
        query={query}
        data-testid={props['data-testid']}
      />
      {diffStatus && (
        <PowerlineDiffStats
          gitStatus={diffStatus}
          size={diffStatsSize}
          onClick={onDiffStatsClick}
          label={t('review.title')}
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
  copyable: boolean;
  t: (key: string, values?: Record<string, string>) => string;
}): PowerlineSegmentData {
  const localLabel = p.projectTooltip || p.projectName;
  return {
    key: 'project',
    icon: p.inSandbox ? Cloud : Folder,
    label: p.projectName,
    color: p.color,
    tooltip: p.inSandbox ? p.t('powerline.tooltipSandbox', { project: p.projectName }) : localLabel,
    // Copy the full local project path when available, else the name.
    copyValue: p.copyable ? localLabel : undefined,
  };
}

/** The git status to badge a PR for: only when the badge is wanted and the status carries a PR. */
function prBadgeStatus(
  gitStatus: GitStatusInfo | undefined,
  show = true,
): GitStatusInfo | undefined {
  return show && gitStatus?.prNumber ? gitStatus : undefined;
}

/** Branch, worktree-branch and worktree-path labels shown in the powerline. */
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
    worktreePath,
    worktreePathShort: worktreePath
      ? worktreePath.split('/').filter(Boolean).pop() || worktreePath
      : '',
  };
}

function hasVisibleDiffStats(gitStatus: GitStatusInfo | undefined): gitStatus is GitStatusInfo {
  if (!gitStatus || gitStatus.state === 'clean') return false;
  return gitStatus.linesAdded > 0 || gitStatus.linesDeleted > 0 || gitStatus.dirtyFileCount > 0;
}

/** The DiffStats chip, as a button when the powerline has a click target. */
function PowerlineDiffStats({
  gitStatus,
  size,
  onClick,
  label,
}: {
  gitStatus: GitStatusInfo;
  size: ThreadPowerlineProps['diffStatsSize'];
  onClick?: ThreadPowerlineProps['onDiffStatsClick'];
  label: string;
}) {
  const stats = (
    <DiffStats
      linesAdded={gitStatus.linesAdded}
      linesDeleted={gitStatus.linesDeleted}
      dirtyFileCount={gitStatus.dirtyFileCount}
      size={size}
      appearance="chip"
    />
  );
  if (!onClick) return stats;
  return (
    <button
      type="button"
      onClick={onClick}
      className="focus-visible:ring-ring shrink-0 rounded-full transition-opacity hover:opacity-80 focus-visible:ring-2 focus-visible:outline-none"
      aria-label={label}
      data-testid="prompt-powerline-diffstats"
    >
      {stats}
    </button>
  );
}

/** The thread's segments (project, branches), `sm` unless the caller asks otherwise. */
function ThreadSegments({
  segments,
  size = 'sm',
  ...rest
}: Pick<PowerlineBarProps, 'segments' | 'size' | 'variant' | 'tooltips' | 'query'> & {
  'data-testid'?: string;
}) {
  if (segments.length === 0) return null;
  return <PowerlineBar segments={segments} size={size} className="min-w-0 shrink" {...rest} />;
}

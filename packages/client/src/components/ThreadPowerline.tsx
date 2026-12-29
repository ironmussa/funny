import type { Thread, GitStatusInfo } from '@funny/shared';
import type { RunnerInfo } from '@funny/shared/runner-protocol';
import { Cloud, Folder, FolderGit2, GitBranch, Server, type LucideIcon } from 'lucide-react';
import { useMemo, type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { DiffStats } from '@/components/DiffStats';
import { PRBadge } from '@/components/PRBadge';
import { ProjectRunnerDetails } from '@/components/ProjectRunnerDetails';
import {
  PowerlineBar,
  type PowerlineBarProps,
  type PowerlineSegmentData,
} from '@/components/ui/powerline-bar';
import { colorFromName } from '@/components/ui/project-chip';
import { hasOwnCheckout, isDoneThread, runsInSandbox } from '@/lib/thread-variant';
import type { Translate } from '@/lib/translate';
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
   * The other machine the project runs on (`useProjectExternalRunner`): the
   * segment shows a server instead of a folder, and its tooltip the runner.
   */
  projectRunner?: RunnerInfo;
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
  /** Additional className for the outer wrapper */
  className?: string;
  /** A list filter's query: the matching part of each segment is marked. */
  query?: string;
  /**
   * Name the branch of a thread that works in the project's own checkout too.
   * By default only a thread with its own checkout (worktree, sandbox) names
   * it; the prompt's footer and the sidebar's rows ask for it.
   */
  sharedBranch?: boolean;
  'data-testid'?: string;
}

/**
 * A thread's powerline, with one look everywhere (thread lists, kanban, prompt
 * footer, thread picker): project / branch, then DiffStats and the PR. The
 * branch shows when the thread has its own checkout; a worktree thread names
 * its base branch and the worktree's directory only in the tooltip (the branch
 * is what a PR, a push and the boards name; the directory is a local detail).
 */
export function ThreadPowerline({
  thread,
  projectName,
  projectColor,
  projectTooltip,
  projectRunner,
  renderProjectMenu,
  gitStatus,
  showDiffStats = true,
  onDiffClick,
  prBadgeTestId,
  className,
  query,
  sharedBranch,
  ...props
}: ThreadPowerlineProps) {
  const { t } = useTranslation();
  const { isWorktree, branchName, showBaseBranch, worktreeBranchLabel, worktreePathShort } =
    resolveBranchLabels(thread, sharedBranch);

  const inSandbox = runsInSandbox(thread);

  const segments = useMemo<PowerlineSegmentData[]>(
    () =>
      threadSegments({
        projectName,
        projectColor,
        projectTooltip,
        projectRunner,
        renderProjectMenu,
        inSandbox,
        branchName,
        showBaseBranch,
        isWorktree,
        worktreeBranchLabel,
        worktreePathShort,
        t,
      }),
    [
      projectName,
      inSandbox,
      projectColor,
      projectTooltip,
      projectRunner,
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
        <ThreadSegments segments={segments} query={query} data-testid={props['data-testid']} />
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
      className="focus-ring-outset phone:min-h-touch inline-flex shrink-0 cursor-pointer items-center rounded-full"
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

/** Project, then the branch or the worktree's branch, each when it applies. */
function threadSegments(p: {
  projectName?: string;
  projectColor?: string;
  projectTooltip?: string;
  projectRunner?: RunnerInfo;
  renderProjectMenu?: (trigger: ReactElement) => ReactNode;
  inSandbox: boolean;
  branchName?: string;
  showBaseBranch: boolean;
  isWorktree: boolean;
  worktreeBranchLabel?: string;
  worktreePathShort: string;
  t: Translate;
}): PowerlineSegmentData[] {
  const segs: PowerlineSegmentData[] = [];
  if (p.projectName) {
    segs.push(
      projectSegment({
        projectName: p.projectName,
        projectTooltip: p.projectTooltip,
        projectRunner: p.projectRunner,
        renderProjectMenu: p.renderProjectMenu,
        inSandbox: p.inSandbox,
        iconColor: p.projectColor || colorFromName(p.projectName),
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
        t: p.t,
      }),
    );
  }
  if (p.isWorktree && p.worktreeBranchLabel) {
    segs.push(
      worktreeSegment({
        branch: p.worktreeBranchLabel,
        branchName: p.branchName,
        path: p.worktreePathShort,
        icon: branchIcon(p, FolderGit2),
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
  t: Translate;
}): PowerlineSegmentData {
  const key = p.isWorktree ? 'powerline.tooltipBaseBranch' : 'powerline.tooltipLocalBranch';
  return {
    key: 'branch',
    icon: p.icon,
    label: p.branchName,
    tooltip: p.t(key, { branch: p.branchName }),
  };
}

function worktreeSegment(p: {
  branch: string;
  branchName?: string;
  path: string;
  icon: LucideIcon;
  t: Translate;
}): PowerlineSegmentData {
  return {
    key: 'worktree-branch',
    icon: p.icon,
    label: p.branch,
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
 * project: it says so instead of showing the local folder and its path. A
 * project pinned to another machine shows that machine.
 */
function projectSegment(p: {
  projectName: string;
  projectTooltip?: string;
  projectRunner?: RunnerInfo;
  renderProjectMenu?: (trigger: ReactElement) => ReactNode;
  inSandbox: boolean;
  iconColor: string;
  t: Translate;
}): PowerlineSegmentData {
  return {
    key: 'project',
    ...projectPlace(p),
    label: p.projectName,
    iconColor: p.iconColor,
    renderTrigger: p.renderProjectMenu,
    keepLabel: true,
  };
}

/** Where the project's work runs, as the segment's icon and tooltip. */
function projectPlace(p: {
  projectName: string;
  projectTooltip?: string;
  projectRunner?: RunnerInfo;
  inSandbox: boolean;
  t: Translate;
}): Pick<PowerlineSegmentData, 'icon' | 'iconOutline' | 'tooltip'> {
  if (p.inSandbox) {
    return { icon: Cloud, tooltip: p.t('powerline.tooltipSandbox', { project: p.projectName }) };
  }
  if (p.projectRunner) {
    return {
      icon: Server,
      iconOutline: true,
      tooltip: <ProjectRunnerDetails runner={p.projectRunner} path={p.projectTooltip} />,
    };
  }
  return { icon: Folder, tooltip: p.projectTooltip || p.projectName };
}

/**
 * The worktree segment's tooltip: its branch, the base branch it came from and
 * the worktree's directory, each when known.
 */
function worktreeSegmentTooltip(p: {
  branch: string;
  base: string;
  path: string;
  t: Translate;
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
function resolveBranchLabels(thread: Thread, sharedBranch = false) {
  const isWorktree = thread.mode === 'worktree';
  const effectiveBranch = resolveThreadBranch(thread);
  const branchName =
    isWorktree && thread.baseBranch ? thread.baseBranch : effectiveBranch || thread.baseBranch;
  const worktreeBranchLabel = isWorktree ? (effectiveBranch ?? '') : '';
  const hidesBranch = !sharedBranch && !hasOwnCheckout(thread);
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

/** The thread's segments (project, branch), at the size of the interface's text. */
function ThreadSegments({
  segments,
  ...rest
}: Pick<PowerlineBarProps, 'segments' | 'query'> & { 'data-testid'?: string }) {
  if (segments.length === 0) return null;
  return <PowerlineBar segments={segments} className="min-w-0 shrink" {...rest} />;
}

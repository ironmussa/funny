import type { GitStatusInfo, Thread } from '@funny/shared';

import { visibleGitStats } from '@/lib/git-stats';
import {
  canShowPowerline,
  hasOwnCheckout,
  isScratch,
  rowReportsMissingWorktree,
} from '@/lib/thread-variant';

/**
 * What a compact row (the sidebar's thread list) shows of a thread, always on
 * one line: its title, then small icons (pull request, running commands, live
 * browser…). Its project, branch and uncommitted changes are in the title's
 * tooltip (`ThreadRowTooltip`).
 */

/** Whether a compact row marks its thread's project, with the project's icon. */
export type CompactRow = 'with-project' | 'without-project';

/**
 * The compact rows of a list: they mark their project only when the listed
 * threads belong to more than one (scratch threads have their own badge).
 */
export function compactRowFor(threads: readonly Thread[]): CompactRow {
  const projectIds = new Set<string>();
  for (const thread of threads) {
    if (!isScratch(thread)) projectIds.add(thread.projectId);
  }
  return projectIds.size > 1 ? 'with-project' : 'without-project';
}

/** The id of the group of the threads without a project. */
export const SCRATCH_GROUP_ID = 'scratch';

/** How many of its threads a project shows in the sidebar until "N more" is clicked. */
export const PROJECT_THREADS_LIMIT = 5;

/** How many more each click shows. */
export const PROJECT_THREADS_STEP = 10;

/** How many threads each project shows, by group id; one without an entry shows the first few. */
export interface ShownThreads {
  [groupId: string]: number;
}

export interface ProjectThreadGroup<T extends Thread> {
  /** The project's id, or `SCRATCH_GROUP_ID`. */
  id: string;
  /** The threads the list shows. */
  threads: T[];
  /** How many threads the project has, the ones left out included. */
  total: number;
}

/**
 * The first threads of each project, for a list grouped by project: the
 * projects by name, so an active thread does not move them, and each one's
 * threads in the list's order. Scratch threads are the last group.
 */
export function groupThreadsByProject<T extends Thread>(
  threads: readonly T[],
  projectName: (projectId: string) => string,
  shown: ShownThreads = {},
): Array<ProjectThreadGroup<T>> {
  const groups = new Map<string, T[]>();
  for (const thread of threads) {
    const id = isScratch(thread) ? SCRATCH_GROUP_ID : thread.projectId;
    const group = groups.get(id);
    if (group) group.push(thread);
    else groups.set(id, [thread]);
  }
  const byName = (a: string, b: string): number => {
    if (a === SCRATCH_GROUP_ID) return 1;
    if (b === SCRATCH_GROUP_ID) return -1;
    const order = projectName(a).localeCompare(projectName(b), undefined, { numeric: true });
    // Two projects with one name keep their places too.
    return order || a.localeCompare(b);
  };
  return Array.from(groups, ([id, group]) => ({
    id,
    threads: group.slice(0, shown[id] ?? PROJECT_THREADS_LIMIT),
    total: group.length,
  })).sort((a, b) => byName(a.id, b.id));
}

/**
 * The git status a compact row shows: its PR and its own unpushed commits. The
 * uncommitted changes are in the tooltip, since their counts take the title's
 * room. The unpushed commits of a local thread are the project checkout's, the
 * same number on every local thread of the project, so they are left out.
 */
function rowGitStatus(
  thread: Thread,
  gitStatus: GitStatusInfo | undefined,
): GitStatusInfo | undefined {
  if (!gitStatus) return undefined;
  return {
    ...gitStatus,
    dirtyFileCount: 0,
    unpushedCommitCount: hasOwnCheckout(thread) ? gitStatus.unpushedCommitCount : 0,
  };
}

interface RowDetails {
  projectName?: string;
  projectColor?: string;
  gitStatus?: GitStatusInfo;
}

/**
 * The project and git status a row's chips show, and the ones its title's
 * tooltip does. Only a compact row has the tooltip and leaves something out.
 */
export function resolveRowDetails(
  thread: Thread,
  { compact, ...all }: RowDetails & { compact?: CompactRow },
): RowDetails & { tooltip?: RowDetails } {
  if (!compact) return all;
  return {
    projectName: compact === 'with-project' ? all.projectName : undefined,
    gitStatus: rowGitStatus(thread, all.gitStatus),
    tooltip: all,
  };
}

/**
 * Whether the powerline has something to show: the project, or the thread's
 * branch when it has its own checkout. Never for a scratch thread, even if an
 * older row still carries a stale `branch`; its row has a scratch-pad icon instead.
 */
export function hasPowerlineContent(thread: Thread, projectName: string | undefined): boolean {
  if (!canShowPowerline(thread)) return false;
  if (projectName) return true;
  if (!hasOwnCheckout(thread)) return false;
  return !!(thread.branch || thread.worktreePath || thread.baseBranch);
}

/** Whether the row's git slot shows a chip or the missing-worktree icon. */
export function showsGitState(thread: Thread, gitStatus: GitStatusInfo | undefined): boolean {
  if (!gitStatus) return false;
  if (rowReportsMissingWorktree(thread, gitStatus)) return true;
  const stats = visibleGitStats(gitStatus);
  return stats.pr || stats.dirty || stats.unpushed;
}

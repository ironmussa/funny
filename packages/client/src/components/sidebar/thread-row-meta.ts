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
 * two lines: its title, then its branch and changes. The project, when every
 * listed row shares it, is only in the title's tooltip (`ThreadRowTooltip`).
 */

/** Whether a compact row names its thread's project. */
export type CompactRow = 'with-project' | 'without-project';

/**
 * The compact rows of a list: they name their project only when the listed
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
 * The git status a compact row shows. The unpushed commits of a local thread are
 * the project checkout's, the same number on every local thread of the project,
 * so they are left out. Its uncommitted changes and its PR stay.
 */
function rowGitStatus(
  thread: Thread,
  gitStatus: GitStatusInfo | undefined,
): GitStatusInfo | undefined {
  if (!gitStatus || hasOwnCheckout(thread)) return gitStatus;
  return { ...gitStatus, unpushedCommitCount: 0 };
}

interface RowDetails {
  projectName?: string;
  gitStatus?: GitStatusInfo;
}

/**
 * The project and git status a row's chips show, and the ones its title's
 * tooltip does. Only a compact row has the tooltip and leaves something out.
 */
export function resolveRowDetails(
  thread: Thread,
  { compact, ...all }: RowDetails & { compact?: CompactRow },
): RowDetails & { sharedBranch?: boolean; tooltip?: RowDetails } {
  if (!compact) return all;
  return {
    projectName: compact === 'with-project' ? all.projectName : undefined,
    gitStatus: rowGitStatus(thread, all.gitStatus),
    // Every row has a second line: a local thread names the project's branch.
    sharedBranch: true,
    tooltip: all,
  };
}

/**
 * Whether the powerline has something to show: the project, or the thread's
 * branch (a local thread's only with `sharedBranch`). Never for a scratch thread, even if an older row still carries a
 * stale `branch`; its row has a scratch-pad icon instead.
 */
export function hasPowerlineContent(
  thread: Thread,
  projectName: string | undefined,
  sharedBranch = false,
): boolean {
  if (!canShowPowerline(thread)) return false;
  if (projectName) return true;
  if (!sharedBranch && !hasOwnCheckout(thread)) return false;
  return !!(thread.branch || thread.worktreePath || thread.baseBranch);
}

/** Whether the row's git slot shows a chip or the missing-worktree icon. */
export function showsGitState(thread: Thread, gitStatus: GitStatusInfo | undefined): boolean {
  if (!gitStatus) return false;
  if (rowReportsMissingWorktree(thread, gitStatus)) return true;
  const stats = visibleGitStats(gitStatus);
  return stats.pr || stats.dirty || stats.unpushed;
}

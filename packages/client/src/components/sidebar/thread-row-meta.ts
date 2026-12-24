import type { GitStatusInfo, Thread } from '@funny/shared';

import { visibleGitStats } from '@/lib/git-stats';
import {
  canShowPowerline,
  hasOwnCheckout,
  isDoneThread,
  isScratch,
  isWorktreeMissing,
} from '@/lib/thread-variant';

/**
 * What a compact row (the sidebar's thread list) shows of a thread: only what
 * tells it apart from the rows beside it. Everything else is in the title's
 * tooltip (`ThreadRowTooltip`).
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

/** How many of its threads a project shows in the sidebar; "View all" has the rest. */
const PROJECT_THREADS_LIMIT = 5;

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
 * projects in the order of their first thread, each one's threads in the
 * list's order. Scratch threads are one more group.
 */
export function groupThreadsByProject<T extends Thread>(
  threads: readonly T[],
): Array<ProjectThreadGroup<T>> {
  const groups = new Map<string, T[]>();
  for (const thread of threads) {
    const id = isScratch(thread) ? SCRATCH_GROUP_ID : thread.projectId;
    const group = groups.get(id);
    if (group) group.push(thread);
    else groups.set(id, [thread]);
  }
  return Array.from(groups, ([id, group]) => ({
    id,
    threads: group.slice(0, PROJECT_THREADS_LIMIT),
    total: group.length,
  }));
}

/**
 * The git status that is the thread's own. The uncommitted files and unpushed
 * commits of a local thread are the project checkout's: the same numbers on
 * every local thread of the project, so they are left out. Its PR stays.
 */
function ownGitStatus(
  thread: Thread,
  gitStatus: GitStatusInfo | undefined,
): GitStatusInfo | undefined {
  if (!gitStatus || hasOwnCheckout(thread)) return gitStatus;
  return { ...gitStatus, dirtyFileCount: 0, unpushedCommitCount: 0 };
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
): RowDetails & { tooltip?: RowDetails } {
  if (!compact) return all;
  return {
    projectName: compact === 'with-project' ? all.projectName : undefined,
    gitStatus: ownGitStatus(thread, all.gitStatus),
    tooltip: all,
  };
}

/**
 * Whether the powerline has something to show: the project or the thread's own
 * branch. Never for a scratch thread, even if an older row still carries a
 * stale `branch`; its row has a scratch-pad icon instead.
 */
export function hasPowerlineContent(thread: Thread, projectName: string | undefined): boolean {
  if (!canShowPowerline(thread)) return false;
  if (projectName) return true;
  return hasOwnCheckout(thread) && !!(thread.branch || thread.worktreePath || thread.baseBranch);
}

/** Whether the row's git slot shows a chip or the missing-worktree icon. */
export function showsGitState(thread: Thread, gitStatus: GitStatusInfo | undefined): boolean {
  if (!gitStatus) return false;
  if (isWorktreeMissing(thread, gitStatus)) return !isDoneThread(thread);
  const stats = visibleGitStats(gitStatus);
  return stats.pr || stats.dirty || stats.unpushed;
}

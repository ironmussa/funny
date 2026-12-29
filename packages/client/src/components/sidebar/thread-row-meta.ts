import type { GitStatusInfo, Thread } from '@funny/shared';

import { visibleGitStats } from '@/lib/git-stats';
import { compareByProjectOrder } from '@/lib/project-order';
import {
  canShowPowerline,
  hasOwnCheckout,
  isScratch,
  rowReportsMissingWorktree,
} from '@/lib/thread-variant';

/**
 * What a compact row (the sidebar's thread list) shows of a thread, on one
 * line: its title, then small icons (pull request, running commands, live
 * browser…). A list that mixes projects adds the project on a second line. Its branch and uncommitted changes are in the row's
 * hover card (`ThreadRowCard`).
 */

/** Whether a compact row marks its thread's project, with its icon and name on a second line. */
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

/** How many more threads of a project each click on "N more" shows. */
export const PROJECT_THREADS_STEP = 10;

/** How many threads each project shows, by group id; one without an entry shows the user's limit. */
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
 * projects in the user's `order`, then by name, so an active thread does not
 * move them, and each one's threads in the list's order. A project shows `limit` threads, or as many as
 * `shown` says when that is more. Scratch threads are the last group. The
 * projects of `projectIds` have a group even without threads.
 */
export function groupThreadsByProject<T extends Thread>(
  threads: readonly T[],
  projectName: (projectId: string) => string,
  limit: number,
  shown: ShownThreads = {},
  order: readonly string[] = [],
  projectIds: readonly string[] = [],
): Array<ProjectThreadGroup<T>> {
  const groups = new Map<string, T[]>(projectIds.map((id) => [id, []]));
  for (const thread of threads) {
    const id = isScratch(thread) ? SCRATCH_GROUP_ID : thread.projectId;
    const group = groups.get(id);
    if (group) group.push(thread);
    else groups.set(id, [thread]);
  }
  const compare = compareByProjectOrder(order);
  const byOrder = (a: string, b: string): number => {
    if (a === SCRATCH_GROUP_ID) return 1;
    if (b === SCRATCH_GROUP_ID) return -1;
    return compare({ id: a, name: projectName(a) }, { id: b, name: projectName(b) });
  };
  return Array.from(groups, ([id, group]) => ({
    id,
    threads: group.slice(0, Math.max(limit, shown[id] ?? 0)),
    total: group.length,
  })).sort((a, b) => byOrder(a.id, b.id));
}

/**
 * The git status a compact row shows: its PR and its own unpushed commits. The
 * uncommitted changes are in the hover card, since their counts take the title's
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
  gitStatus?: GitStatusInfo;
}

/**
 * The project and git status a row's chips show, and the git status its
 * hover card does. Only a compact row leaves something out.
 */
export function resolveRowDetails(
  thread: Thread,
  { compact, ...all }: RowDetails & { compact?: CompactRow },
): RowDetails & { card?: Pick<RowDetails, 'gitStatus'> } {
  if (!compact) return all;
  return {
    projectName: compact === 'with-project' ? all.projectName : undefined,
    gitStatus: rowGitStatus(thread, all.gitStatus),
    card: { gitStatus: all.gitStatus },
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

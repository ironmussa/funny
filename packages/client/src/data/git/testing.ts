import type { GitStatusInfo, Thread } from '@funny/shared';

import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { placeStatus, type ProjectGitStatus } from './entries';
import { getGitData, nextGitSeq, writePlaced, writeProjectStatus } from './store';

type SeededStatus = Partial<GitStatusInfo>;

const NOTHING: ProjectGitStatus = {
  state: 'clean',
  dirtyFileCount: 0,
  unpushedCommitCount: 0,
  unpulledCommitCount: 0,
  hasRemoteBranch: false,
  isMergedIntoBase: false,
  linesAdded: 0,
  linesDeleted: 0,
};

/**
 * Make these the session's Git state (tests and stories): the status of each
 * thread, as a project's request answers it. Threads need no row. Two local
 * threads of a project share its folder: only one branch can have changes.
 */
export function seedGitStatus(
  threads: ReadonlyArray<readonly [Thread, SeededStatus]>,
  { projects = {} }: { projects?: Record<string, SeededStatus> } = {},
  layer: DataLayer = getDataLayer(),
): void {
  const data = getGitData(layer);
  const seq = nextGitSeq(data);
  data.checkouts.replaceAll([]);
  data.comparisons.replaceAll([]);
  for (const [thread, seeded] of threads) {
    const status = { threadId: thread.id, branchKey: '', ...NOTHING, ...seeded };
    // A clean one says nothing of the folder it shares with another thread.
    const kind = status.dirtyFileCount > 0 || !thread.branch ? 'folder' : 'project';
    const placed = placeStatus(thread, layer.userId, status, kind, undefined);
    writePlaced(data, thread.projectId, placed, seq);
  }
  for (const [projectId, seeded] of Object.entries(projects)) {
    writeProjectStatus(projectId, { ...NOTHING, ...seeded }, seq, layer);
  }
}

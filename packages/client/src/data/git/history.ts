import type { DomainError } from '@funny/shared/errors';
import type { Result } from 'neverthrow';

import {
  gitApi,
  type GraphBranchScope,
  type GraphFocusQuery,
  type GraphRefFilter,
} from '@/lib/api/git';

import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { askGit, viewCheckoutKey, viewRepositoryKey, type GitView } from './ask';
import { getGitData, markPlaceChanged } from './store';

/**
 * The commits of a repository. What a commit holds never changes, so it is
 * asked for once in a session. The lists (the graph's pages, its authors, the
 * reflog) are read again each time, and shared only while in flight.
 */

/** The commits a graph walks: which branches, around which one, through which refs. */
export interface GraphWalk {
  branchScope: GraphBranchScope;
  focus: GraphFocusQuery | null;
  refFilter: GraphRefFilter;
}

const historyPlace = (view: GitView, layer: DataLayer) => `${viewCheckoutKey(view, layer)}#history`;

/** A commit or a ref may have moved: a page being read now does not answer who asks next. */
export function historyMayHaveChanged(view: GitView, layer: DataLayer = getDataLayer()): void {
  markPlaceChanged(getGitData(layer), historyPlace(view, layer));
}

function askHistory<T>(
  view: GitView,
  what: readonly unknown[],
  load: (signal: AbortSignal) => PromiseLike<Result<T, DomainError>>,
  signal: AbortSignal | undefined,
): Promise<Result<T, DomainError>> {
  const place = historyPlace(view, getDataLayer());
  return askGit({ place, what, load, freshMs: 0 }, signal);
}

/** One page of the graph's log. */
export function askGraphLog(
  view: GitView,
  { branchScope, focus, refFilter }: GraphWalk,
  { limit, skip }: { limit: number; skip: number },
  signal?: AbortSignal,
) {
  const { threadId, projectModeId } = view;
  return askHistory(
    view,
    ['graph-log', branchScope, focus, refFilter, limit, skip],
    (abort) =>
      threadId
        ? gitApi.getGitGraphLog(threadId, limit, branchScope, skip, abort, focus, refFilter)
        : gitApi.projectGitGraphLog(
            projectModeId ?? '',
            limit,
            branchScope,
            skip,
            abort,
            focus,
            refFilter,
          ),
    signal,
  );
}

/** Every author of the commits the graph walks. */
export function askGraphAuthors(
  view: GitView,
  { branchScope, focus, refFilter }: GraphWalk,
  signal?: AbortSignal,
) {
  const { threadId, projectModeId } = view;
  return askHistory(
    view,
    ['graph-authors', branchScope, focus, refFilter],
    (abort) =>
      threadId
        ? gitApi.getGitGraphAuthors(threadId, branchScope, focus, abort, refFilter)
        : gitApi.projectGitGraphAuthors(projectModeId ?? '', branchScope, focus, abort, refFilter),
    signal,
  );
}

/** The rebases recorded in the checkout's reflog. */
export function askReflogEvents(view: GitView, signal?: AbortSignal) {
  const { threadId, projectModeId } = view;
  return askHistory(
    view,
    ['reflog-events'],
    (abort) =>
      threadId
        ? gitApi.getReflogEvents(threadId, abort)
        : gitApi.projectReflogEvents(projectModeId ?? '', abort),
    signal,
  );
}

function askCommit<T>(
  view: GitView,
  what: readonly unknown[],
  load: () => PromiseLike<Result<T, DomainError>>,
): Promise<Result<T, DomainError>> {
  return askGit({ place: `${viewRepositoryKey(view)}#commits`, what, load, freshMs: Infinity });
}

/** The files a commit changed. */
export function askCommitFiles(view: GitView, hash: string) {
  const { threadId, projectModeId } = view;
  return askCommit(view, ['files', hash], () =>
    threadId
      ? gitApi.getCommitFiles(threadId, hash)
      : gitApi.projectCommitFiles(projectModeId ?? '', hash),
  );
}

/** A commit's message below its first line. */
export function askCommitBody(view: GitView, hash: string) {
  const { threadId, projectModeId } = view;
  return askCommit(view, ['body', hash], () =>
    threadId
      ? gitApi.getCommitBody(threadId, hash)
      : gitApi.projectCommitBody(projectModeId ?? '', hash),
  );
}

/** What a commit changed in one file. */
export function askCommitFileDiff(view: GitView, hash: string, path: string) {
  const { threadId, projectModeId } = view;
  return askCommit(view, ['file-diff', hash, path], () =>
    threadId
      ? gitApi.getCommitFileDiff(threadId, hash, path)
      : gitApi.projectCommitFileDiff(projectModeId ?? '', hash, path),
  );
}

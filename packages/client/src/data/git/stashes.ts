import type { DomainError } from '@funny/shared/errors';
import type { Result } from 'neverthrow';

import { gitApi } from '@/lib/api/git';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';
import { askGit, viewRepositoryKey, type GitView } from './ask';
import { getGitData, markPlaceChanged } from './store';

/**
 * The stashes of a repository: one list, which every checkout of it shares, so
 * a stash made in one view shows in the others. What a stash holds is named by
 * its position, which moves when another one is dropped: it is never kept.
 */

const STASHES_STALE_MS = 5_000;

export interface StashEntry {
  index: string;
  message: string;
  createdAt: number;
}

const stashesPlace = (view: GitView, layer: DataLayer) =>
  `${viewRepositoryKey(view, layer)}#stashes`;

/**
 * The stash list of `repository`, one shared query whichever of its views asks.
 * A view that stays open follows its repository (`useStashes`): a thread's is
 * known only once its row is loaded.
 */
export function stashesQuery(view: GitView, repository: string) {
  const { threadId, projectModeId } = view;
  return {
    queryKey: ['git', 'stashes', repository] as const,
    queryFn: async ({ signal }: { signal: AbortSignal }): Promise<StashEntry[]> => {
      const { entries } = await unwrapResult(
        threadId
          ? gitApi.stashList(threadId, signal)
          : gitApi.projectStashList(projectModeId ?? '', signal),
      );
      return entries;
    },
    staleTime: STASHES_STALE_MS,
  };
}

/** A stash was made or dropped: the views that show the list read it again, once for all. */
export async function stashesMayHaveChanged(
  view: GitView,
  layer: DataLayer = getDataLayer(),
): Promise<void> {
  const { queryKey } = stashesQuery(view, viewRepositoryKey(view, layer));
  markPlaceChanged(getGitData(layer), stashesPlace(view, layer));
  // A list being read now may lack the change, whether or not a view shows it.
  await layer.queryClient.cancelQueries({ queryKey, exact: true });
  await layer.queryClient.invalidateQueries({ queryKey, exact: true });
}

/** Read the list again even when no view shows it. A failure leaves the last one. */
export async function refreshStashes(
  view: GitView,
  layer: DataLayer = getDataLayer(),
): Promise<void> {
  await stashesMayHaveChanged(view, layer);
  await layer.queryClient.prefetchQuery(stashesQuery(view, viewRepositoryKey(view, layer)));
}

function askStash<T>(
  view: GitView,
  what: readonly unknown[],
  load: () => PromiseLike<Result<T, DomainError>>,
): Promise<Result<T, DomainError>> {
  return askGit({ place: stashesPlace(view, getDataLayer()), what, load, freshMs: 0 });
}

/** The files a stash holds. */
export function askStashFiles(view: GitView, index: string) {
  const { threadId, projectModeId } = view;
  return askStash(view, ['files', index], () =>
    threadId
      ? gitApi.stashShow(threadId, index)
      : gitApi.projectStashShow(projectModeId ?? '', index),
  );
}

/** What a stash changed in one file. */
export function askStashFileDiff(view: GitView, index: string, path: string) {
  const { threadId, projectModeId } = view;
  return askStash(view, ['file-diff', index, path], () =>
    threadId
      ? gitApi.stashFileDiff(threadId, index, path)
      : gitApi.projectStashFileDiff(projectModeId ?? '', index, path),
  );
}

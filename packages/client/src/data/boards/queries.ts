import type { BoardArtifact } from '@/lib/api/artifacts';
import { artifactsApi } from '@/lib/api/artifacts';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

/**
 * Boards (board-artifacts): the current version of a board a thread's agent
 * drew. Request-shaped: each new version arrives as an `artifact:board_updated`
 * notice, which refetches the board when it is newer than the one held.
 */

const boardKey = (id: string) => ['boards', id] as const;

export function boardQuery(id: string) {
  return {
    queryKey: boardKey(id),
    queryFn: (): Promise<BoardArtifact> => unwrapResult(artifactsApi.getBoard(id)),
    // Versions come by notice; a read is only needed when one says so.
    staleTime: Infinity,
  };
}

/** A notice of a board's new version: refetch it when the held one is older. */
export function applyBoardUpdated(
  notice: { artifactId: string; version: number },
  layer: DataLayer = getDataLayer(),
): void {
  if (layer.disposed) return;
  const held = layer.queryClient.getQueryData<BoardArtifact>(boardKey(notice.artifactId));
  if (held && held.version >= notice.version) return;
  void layer.queryClient.invalidateQueries({ queryKey: boardKey(notice.artifactId) });
}

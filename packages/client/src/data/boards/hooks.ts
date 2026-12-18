import type { BoardArtifact } from '@/lib/api/artifacts';

import { useDataQuery } from '../hooks';
import { boardQuery } from './queries';

export type BoardState =
  | { status: 'loading' }
  /** The caller cannot read it (deleted, share revoked) or it failed to load. */
  | { status: 'unavailable' }
  | { status: 'ready'; board: BoardArtifact };

/** A board and its newer versions as they arrive. */
export function useBoard(id: string): BoardState {
  const result = useDataQuery(boardQuery(id));
  if (result.data) return { status: 'ready', board: result.data };
  return result.isError ? { status: 'unavailable' } : { status: 'loading' };
}

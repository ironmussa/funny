import { useCallback, useEffect, useSyncExternalStore } from 'react';

import { useDataLayer } from '../hooks';
import { ensureCommitAvatars } from './loaders';
import { getCommitAvatarsStore } from './store';

/**
 * GitHub avatar URL per commit SHA of a project, asking GitHub about the
 * commits of `shas` it was not asked about yet. The map is the project's for
 * the session: a git context the project already showed needs no request.
 */
export function useCommitAvatars(
  projectId: string | null | undefined,
  shas: readonly string[],
  skip?: ReadonlySet<string>,
): ReadonlyMap<string, string> {
  const layer = useDataLayer();
  const store = getCommitAvatarsStore(layer);
  const read = useCallback(() => store.avatarsOf(projectId), [store, projectId]);
  const avatars = useSyncExternalStore(store.subscribe, read, read);

  useEffect(() => {
    if (!projectId || shas.length === 0) return;
    void ensureCommitAvatars(projectId, shas, { skip }, layer);
  }, [projectId, shas, skip, layer]);

  return avatars;
}

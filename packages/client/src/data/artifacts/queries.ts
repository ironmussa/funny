import { artifactsApi, type ArtifactDetail, type ArtifactInfo } from '@/lib/api/artifacts';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

/**
 * The caller's artifacts (form-artifacts). Request-shaped: answers arrive from
 * people outside funny with no realtime event, so readers see them on the next
 * read (a short `staleTime`, and the view's refresh).
 */

const ARTIFACTS_KEY = ['artifacts'] as const;
const artifactKey = (id: string) => ['artifacts', id] as const;

export function artifactsQuery() {
  return {
    queryKey: ARTIFACTS_KEY,
    queryFn: (): Promise<ArtifactInfo[]> => unwrapResult(artifactsApi.listArtifacts()),
    staleTime: 15_000,
  };
}

export function artifactQuery(id: string) {
  return {
    queryKey: artifactKey(id),
    queryFn: (): Promise<ArtifactDetail> => unwrapResult(artifactsApi.getArtifact(id)),
    staleTime: 15_000,
  };
}

/** Re-read the list and every open artifact, after a write or on request. */
export function refreshArtifacts(layer: DataLayer = getDataLayer()): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({ queryKey: ARTIFACTS_KEY });
}

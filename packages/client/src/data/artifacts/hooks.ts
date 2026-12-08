import type { ArtifactDetail, ArtifactInfo } from '@/lib/api/artifacts';

import { useDataQuery } from '../hooks';
import { artifactQuery, artifactsQuery } from './queries';

/** The caller's artifacts, newest first; `undefined` while loading. */
export function useArtifacts(): ArtifactInfo[] | undefined {
  return useDataQuery(artifactsQuery()).data;
}

/** One artifact with its content and every link's answers; `undefined` while loading. */
export function useArtifact(id: string): ArtifactDetail | undefined {
  return useDataQuery(artifactQuery(id)).data;
}

import type { ArtifactDetail, ArtifactInfo } from '@/lib/api/artifacts';

import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { artifactQuery, artifactsQuery } from './queries';

/** A complete form artifact with one open link, for tests and stories; overrides win. */
export function buildArtifact(overrides: Partial<ArtifactDetail> = {}): ArtifactDetail {
  return {
    id: 'artifact-1',
    type: 'form',
    title: 'Pricing discovery',
    createdAt: '2026-11-20T00:00:00.000Z',
    questionCount: 2,
    links: [{ id: 'link-1', label: 'Luis', createdAt: '2026-11-20T00:00:00.000Z', answered: 1 }],
    content: {
      title: 'Pricing discovery',
      sections: [
        {
          title: 'Load',
          questions: [
            { id: 'q1', text: 'What load do you expect?' },
            { id: 'q2', text: 'Who approves discounts?' },
          ],
        },
      ],
    },
    responses: [{ linkId: 'link-1', answers: { q1: '10k requests per second' } }],
    ...overrides,
  };
}

/** Make `artifacts` what the list and each artifact's readers see, without a request. */
export function seedArtifacts(
  artifacts: ArtifactDetail[],
  layer: DataLayer = getDataLayer(),
): void {
  layer.queryClient.setQueryData<ArtifactInfo[]>(artifactsQuery().queryKey, artifacts);
  for (const artifact of artifacts) {
    layer.queryClient.setQueryData<ArtifactDetail>(artifactQuery(artifact.id).queryKey, artifact);
  }
}

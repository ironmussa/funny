import type { CreateFormArtifactBody } from '@funny/shared/contracts/artifacts';
import type { DomainError } from '@funny/shared/errors';
import type { ResultAsync } from 'neverthrow';

import { artifactsApi, type CreatedArtifact, type CreatedArtifactLink } from '@/lib/api/artifacts';

import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { refreshArtifacts } from './queries';

/**
 * Writes on the caller's artifacts. None is optimistic: the server may refuse
 * the Markdown or the link limit, and a link exists only once the server has
 * answered its path. Lists are re-read on success; the caller shows the error.
 */

function refreshing<T>(
  call: ResultAsync<T, DomainError>,
  layer: DataLayer,
): ResultAsync<T, DomainError> {
  return call.map((value) => {
    refreshArtifacts(layer);
    return value;
  });
}

export function createFormArtifact(
  data: CreateFormArtifactBody,
  layer: DataLayer = getDataLayer(),
): ResultAsync<CreatedArtifact, DomainError> {
  return refreshing(artifactsApi.createFormArtifact(data), layer);
}

export function removeArtifact(
  id: string,
  layer: DataLayer = getDataLayer(),
): ResultAsync<{ ok: true }, DomainError> {
  return refreshing(artifactsApi.removeArtifact(id), layer);
}

export function createArtifactLink(
  id: string,
  label: string | undefined,
  layer: DataLayer = getDataLayer(),
): ResultAsync<CreatedArtifactLink, DomainError> {
  return refreshing(artifactsApi.createArtifactLink(id, label), layer);
}

export function revokeArtifactLink(
  id: string,
  linkId: string,
  layer: DataLayer = getDataLayer(),
): ResultAsync<{ ok: true }, DomainError> {
  return refreshing(artifactsApi.revokeArtifactLink(id, linkId), layer);
}

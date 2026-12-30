import type { DomainError } from '@funny/shared/errors';
import type { ResultAsync } from 'neverthrow';

import {
  secretRequestsApi,
  type AnswerSecretRequestInput,
  type SecretRequestView,
} from '@/lib/api/secret-requests';

import type { DataLayer } from '../data-layer';
import { refreshAllProjectSecrets } from '../project-secrets/queries';
import { getDataLayer } from '../runtime';
import { storeSecretRequest } from './queries';

/**
 * Answer a secret request. Not optimistic: the server may refuse it (expired,
 * already answered, a shared secret without `manage`), and a secret must not
 * show as saved before it is. The caller shows the error.
 */
export function answerSecretRequest(
  input: AnswerSecretRequestInput,
  layer: DataLayer = getDataLayer(),
): ResultAsync<SecretRequestView, DomainError> {
  return secretRequestsApi.answer(input).map((view) => {
    storeSecretRequest(view, layer);
    return view;
  });
}

/** Approve deleting the secret a request names. Not optimistic: the server may refuse it. */
export function approveSecretDeletion(
  threadId: string,
  requestId: string,
  layer: DataLayer = getDataLayer(),
): ResultAsync<SecretRequestView, DomainError> {
  return secretRequestsApi.approveDeletion(threadId, requestId).map((view) => {
    storeSecretRequest(view, layer);
    refreshAllProjectSecrets(layer);
    return view;
  });
}

/** Decline a secret request. */
export function declineSecretRequest(
  threadId: string,
  requestId: string,
  layer: DataLayer = getDataLayer(),
): ResultAsync<SecretRequestView, DomainError> {
  return secretRequestsApi.decline(threadId, requestId).map((view) => {
    storeSecretRequest(view, layer);
    return view;
  });
}

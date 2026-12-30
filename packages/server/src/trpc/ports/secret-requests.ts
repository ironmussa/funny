/**
 * Secret requests on one thread (openspec agent-secret-requests), for the
 * `secretRequests` tRPC router. The procedure authorized the thread; the
 * service checks the request belongs to it and that only its owner answers.
 * No answer carries a value.
 */

import { failure, type ApiFailure, type SecretRequestsPort } from '@funny/api';

import { log } from '../../lib/logger.js';
import {
  secretRequests,
  type SecretRequestError,
  type SecretRequestsService,
} from '../../services/secret-requests/index.js';

const STATUS: Record<
  Exclude<SecretRequestError['kind'], 'storage'>,
  400 | 403 | 404 | 409 | 429
> = {
  'not-found': 404,
  refused: 403,
  forbidden: 403,
  invalid: 400,
  limited: 429,
  conflict: 409,
};

function requestFailure(error: SecretRequestError): ApiFailure {
  if (error.kind === 'storage') {
    log.error('Secret requests storage failure', {
      namespace: 'secret-requests',
      error: error.message,
    });
    return failure(500, 'Internal error');
  }
  return failure(STATUS[error.kind], error.message);
}

function createSecretRequestsPort(
  service: () => SecretRequestsService = secretRequests,
): SecretRequestsPort {
  return {
    async get(userId, threadId, requestId) {
      return service().get(userId, threadId, requestId).mapErr(requestFailure);
    },
    async answer(userId, input) {
      return service().answer(userId, input).mapErr(requestFailure);
    },
    async approveDeletion(userId, threadId, requestId) {
      return service().approveDeletion(userId, threadId, requestId).mapErr(requestFailure);
    },
    async decline(userId, threadId, requestId) {
      return service().decline(userId, threadId, requestId).mapErr(requestFailure);
    },
  };
}

export const secretRequestsPort = createSecretRequestsPort();

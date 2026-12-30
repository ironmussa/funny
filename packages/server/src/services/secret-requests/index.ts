/**
 * @domain subdomain: Projects
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * The process's secret request service (openspec agent-secret-requests) on
 * the server's database, and the timer that expires unanswered requests.
 */

import { scheduleRepeating } from '@funny/shared/async';
import { errorMessage } from '@funny/shared/errors';

import { db } from '../../db/index.js';
import * as keyring from '../../lib/crypto.js';
import { log } from '../../lib/logger.js';
import { projectAccessAllows } from '../project-access.js';
import { projectSecretsService, removeNamedSecret } from '../project-secrets.js';
import { sandboxThreadOfRunner } from '../runner-scope.js';
import type { RunnerPorts } from '../runner-thread-launcher.js';
import { postThreadFollowUp } from '../thread-follow-ups.js';
import { sandboxWaker } from '../thread-sandboxes/sandbox-lifecycle.js';
import { createSecretRequestsService, type SecretRequestsService } from './service.js';

export type { SecretRequestError, SecretRequestsService } from './service.js';
export { fileExpiresAt, isExistingFile } from './service.js';

/** How often unanswered requests are checked for expiry. */
const EXPIRY_INTERVAL_MS = 60_000;

let ports: RunnerPorts | null = null;
let built: SecretRequestsService | null = null;

function build(): SecretRequestsService {
  return createSecretRequestsService({
    db,
    newId: () => crypto.randomUUID(),
    now: () => new Date(),
    crypto: keyring,
    sandboxThreadOfRunner,
    setProjectSecret: (userId, input) => projectSecretsService().set(userId, input),
    removeProjectSecret: (userId, target) =>
      removeNamedSecret(projectSecretsService(), userId, target),
    canManageProject: (userId, projectId) => projectAccessAllows(userId, projectId, 'manage'),
    async postFollowUp(ownerId, threadId, content) {
      // Read at call time: before start the outcome is only on the card.
      if (!ports) throw new Error('no runner is connected');
      const sent = await postThreadFollowUp(ports, ownerId, threadId, { content }, sandboxWaker());
      if (sent.isErr()) throw new Error(sent.error.message);
    },
  });
}

/** The process's secret request service. */
export function secretRequests(): SecretRequestsService {
  built ??= build();
  return built;
}

/**
 * Give secret requests the server's runner transport, at start, and expire
 * unanswered requests every minute. Returns the timer's stop.
 */
export function startSecretRequests(deps: { ports: RunnerPorts }) {
  ports = deps.ports;
  return scheduleRepeating(
    async () => {
      const expired = await secretRequests().expireDue();
      if (expired.isErr()) throw new Error(expired.error.message);
      const wiped = await secretRequests().wipeUntaken();
      if (wiped.isErr()) throw new Error(wiped.error.message);
    },
    EXPIRY_INTERVAL_MS,
    {
      unref: true,
      onError: (cause) =>
        log.warn('Could not expire secret requests', {
          namespace: 'secret-requests',
          error: errorMessage(cause),
        }),
    },
  );
}

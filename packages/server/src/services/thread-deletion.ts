/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * Deletes a thread on the server: its row and what the server keeps about it.
 * Its workspace on a runner is the caller's to remove, before or after.
 */

import { repos } from '../db/repos.js';
import { forgetThreadOwnership } from './data-ownership.js';
import * as runnerResolver from './runner-resolver.js';
import { spawnRequests } from './spawn-requests/index.js';
import { forgetThreadMessages } from './thread-messages/index.js';
import * as threadRegistry from './thread-registry.js';
import { destroyThreadSandbox } from './thread-sandboxes/sandbox-lifecycle.js';

export async function deleteThreadFromServer(threadId: string): Promise<void> {
  // Before its rows go: they name the agents and commands the run has at work.
  const { cancelRunOfThread } = await import('./workflow-runs/index.js');
  await cancelRunOfThread(threadId);
  await repos.threads().deleteThread(threadId);
  await forgetThreadMessages(threadId);
  forgetThreadOwnership(threadId);
  await threadRegistry.unregisterThread(threadId);
  runnerResolver.uncacheThread(threadId);

  // A sandbox thread's machine goes with it (thread-sandboxes). Provider calls
  // take seconds, so nobody waits for them.
  void destroyThreadSandbox(threadId);
  // Its secret requests take no answer, and an untaken value is wiped
  // (agent-secret-requests).
  void import('./secret-requests/index.js').then(({ secretRequests }) =>
    secretRequests().cancelForThread(threadId),
  );
  await spawnRequests.cancelForThread(threadId);
}

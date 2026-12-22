/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 */

import type { AgentModel, AgentProvider, PermissionMode } from '@funny/shared';

import { log } from '../../lib/logger.js';
import { startAgent } from '../agent-runner-control.js';
import { markThreadFailed, type CreateAndStartThreadParams } from './create-context.js';

/**
 * Start a new thread's agent after its create answered (do not await it). The
 * start (the rewind checkpoint on a slow disk, the provider's spawn) can
 * outlast the server's 30 s tunnel, which then reported a thread that exists
 * and runs as a failed create. A failed start marks the thread failed and
 * tells its owner (`failStart` in agent-lifecycle). The user's message must be
 * stored already: the thread view loads its messages as soon as it opens.
 */
export async function startCreatedAgent(created: {
  threadId: string;
  params: CreateAndStartThreadParams;
  prompt: string;
  cwd: string;
  provider: AgentProvider;
  model: AgentModel;
  permissionMode: PermissionMode;
}): Promise<void> {
  const { threadId, params } = created;
  try {
    const started = await startAgent(
      threadId,
      created.prompt,
      created.cwd,
      created.model,
      created.permissionMode,
      params.images,
      params.disallowedTools,
      params.allowedTools,
      created.provider,
      undefined,
      true, // skipMessageInsert — inserted before the create answered
      params.effort,
    );
    if (started.isErr()) {
      log.error('Failed to start agent for a new thread', {
        namespace: 'thread-service',
        threadId,
        error: started.error.message,
      });
    }
  } catch (err) {
    log.error('Agent start threw for a new thread', {
      namespace: 'thread-service',
      threadId,
      error: String(err),
    });
    await markThreadFailed(params.userId, threadId);
  }
}

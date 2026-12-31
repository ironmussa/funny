/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * The Git checkpoint taken at the latest user message, which a rewind returns to:
 * at the start of a turn, and when a message joins the open one (openspec
 * thread-message-steer).
 */

import { errorMessage } from '@funny/shared/errors';

import { log } from '../../lib/logger.js';
import { captureGitCheckpoint } from '../git-checkpoints.js';
import type { IThreadManager } from '../server-interfaces.js';
import { getServices } from '../service-registry.js';
import { planWorkspace } from './launch-plan.js';

/** A failed capture must not block the agent; it simply keeps rewind disabled. */
export async function captureRewindCheckpoint(
  threadManager: IThreadManager,
  threadId: string,
  cwd: string,
): Promise<void> {
  try {
    // One message is enough: the answer always carries the thread's latest
    // user message, from outside the window when it has to.
    const detail = await threadManager.getThreadWithMessages(threadId, 1);
    const latestUserMessage =
      detail?.lastUserMessage ??
      detail?.messages
        ?.slice()
        .reverse()
        .find((message: any) => message.role === 'user');
    if (!latestUserMessage?.id) {
      throw new Error('No user message is available for checkpointing');
    }
    await captureGitCheckpoint({ threadId, messageId: latestUserMessage.id, cwd });
    await threadManager.updateThread(threadId, { fileCheckpointingEnabled: 1 });
  } catch (err) {
    await threadManager.updateThread(threadId, { fileCheckpointingEnabled: 0 });
    log.warn('Failed to capture Git checkpoint; rewind remains disabled', {
      namespace: 'agent',
      threadId,
      cwd,
      error: errorMessage(err),
    });
  }
}

/** The checkpoint a start takes, for a message that joined the open turn. */
export async function captureLatestMessageCheckpoint(
  threadManager: IThreadManager,
  threadId: string,
): Promise<void> {
  const thread = await threadManager.getThread(threadId);
  if (!thread) return;
  const project = thread.projectId
    ? await getServices().projects.getProject(thread.projectId)
    : undefined;
  const workspace = planWorkspace(thread, project);
  if (workspace.isErr() || !workspace.value.gitSnapshots) return;
  await captureRewindCheckpoint(threadManager, threadId, workspace.value.cwd);
}

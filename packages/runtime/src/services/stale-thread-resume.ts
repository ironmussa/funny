/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * Resumes the threads a previous runner process left `running`.
 */

import {
  AUTO_RESUME_MESSAGE_AUTHOR,
  type AgentModel,
  type AgentProvider,
  type PermissionMode,
} from '@funny/shared';
import { errorMessage } from '@funny/shared/errors';

import { log } from '../lib/logger.js';
import { isAgentRunning, isAgentStarting, isTurnOpen, startAgent } from './agent-runner-control.js';
import { autoResumeRecoveryReason } from './agent-startup/recover-context.js';
import {
  invalidateThreadCache,
  remoteListStaleThreads,
  remoteMarkStaleThreads,
} from './remote-thread-data-client.js';
import type { RuntimeThreadRecord } from './server-interfaces.js';
import { getServices } from './service-registry.js';
import * as tm from './thread-manager.js';

/** The prompt the runner sends to resume a thread its restart interrupted. */
const AUTO_RESUME_PROMPT = 'continue';

/** This process already has an agent for the thread, so it is not interrupted. */
const hasAgent = (threadId: string): boolean =>
  isAgentStarting(threadId) || isAgentRunning(threadId);

/**
 * One job, to call until it resolves. It rejects only before any thread is
 * resumed, and keeps what it learned for the next call: the threads are listed
 * without a change on the server, so a lost answer is asked for again, and
 * then marked by id, so a lost answer to that loses nothing either.
 */
export function createStaleThreadResume(): (signal: AbortSignal) => Promise<void> {
  let found: { ids: string[]; marked: boolean } | undefined;

  return async (signal) => {
    if (!found) {
      const { threads, marked } = await remoteListStaleThreads();
      found = { ids: threads.map((thread) => String(thread.id)), marked };
    }
    if (!found.marked) {
      const toMark = found.ids.filter((id) => !hasAgent(id));
      if (signal.aborted) return;
      // No id would mean every stale thread of the runner.
      if (toMark.length > 0) await remoteMarkStaleThreads(toMark);
      found.marked = true;
    }
    if (found.ids.length === 0) return;

    log.info(`Found ${found.ids.length} thread(s) a previous runner left running, resuming`, {
      namespace: 'server',
      count: found.ids.length,
      threadIds: found.ids,
    });
    for (const threadId of found.ids) {
      if (signal.aborted) return;
      try {
        await resumeThread(threadId, signal);
      } catch (err) {
        log.error('Failed to auto-resume thread', {
          namespace: 'server',
          threadId,
          error: errorMessage(err),
        });
      }
    }
  };
}

async function resumeThread(threadId: string, signal: AbortSignal): Promise<void> {
  // As it is now: since it was listed, someone may have started or stopped it.
  invalidateThreadCache(threadId);
  const thread = await tm.getThread(threadId);
  if (thread?.status !== 'interrupted') return;
  if (hasAgent(threadId)) return keepRunning(threadId);

  const cwd = await workingDirectory(thread);
  if (!cwd) return;

  // Interrupted before its agent saved a session: rebuild the context, or
  // the agent would receive only `continue` and not the user's request.
  const recoveryReason = autoResumeRecoveryReason(thread);
  if (recoveryReason) {
    await tm.updateThread(threadId, { contextRecoveryReason: recoveryReason });
  }
  await sendContinue(thread, cwd, () => !signal.aborted && !hasAgent(threadId));
}

/** Marked while its agent was starting here: the thread is at work, not interrupted. */
async function keepRunning(threadId: string): Promise<void> {
  if (!isTurnOpen(threadId)) return;
  await tm.updateThread(threadId, { status: 'running', completedAt: null });
}

async function workingDirectory(thread: RuntimeThreadRecord): Promise<string | undefined> {
  if (thread.worktreePath) return thread.worktreePath;
  const path = await getServices().projects.resolveProjectPath(thread.projectId, thread.userId);
  if (path.isOk()) return path.value;
  log.warn('Cannot auto-resume thread — failed to resolve project path', {
    namespace: 'server',
    threadId: thread.id,
    error: path.error.message,
  });
  return undefined;
}

async function sendContinue(
  thread: RuntimeThreadRecord,
  cwd: string,
  mayStart: () => boolean,
): Promise<void> {
  if (!mayStart()) return;
  // This prompt is the runner's, not the user's: it is marked so the UI
  // shows a resume divider instead of a user card. The interrupted-resume
  // system note tells the agent what happened.
  await tm.insertMessage({
    threadId: thread.id,
    role: 'user',
    content: AUTO_RESUME_PROMPT,
    model: thread.model,
    permissionMode: thread.permissionMode,
    author: AUTO_RESUME_MESSAGE_AUTHOR,
  });
  // The user may have sent a message while that one was saved.
  if (!mayStart()) return;
  const resumed = await startAgent(
    thread.id,
    AUTO_RESUME_PROMPT,
    cwd,
    // SAFETY: the thread's stored model, permission mode and provider were
    // validated when they were saved; the row types them as plain strings.
    thread.model as AgentModel | undefined,
    // SAFETY: as for the model above.
    thread.permissionMode as PermissionMode | undefined,
    undefined,
    undefined,
    undefined,
    // SAFETY: as for the model above.
    thread.provider as AgentProvider | undefined,
    undefined,
    true, // skipMessageInsert: the marked message above is the turn's prompt
  );
  if (resumed.isErr()) throw new Error(resumed.error.message);

  log.info('Auto-resumed thread', {
    namespace: 'server',
    threadId: thread.id,
    model: thread.model,
    provider: thread.provider,
  });
}

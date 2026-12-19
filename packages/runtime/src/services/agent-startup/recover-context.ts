import type { ImageAttachment } from '@funny/shared';

import { log } from '../../lib/logger.js';
import type { IThreadManager } from '../server-interfaces.js';
import { buildThreadRecovery, needsContextRecovery } from '../thread-context-builder.js';

interface Args {
  threadId: string;
  prompt: string;
  thread:
    | { sessionId?: string | null; mergedAt?: string | null; contextRecoveryReason?: string | null }
    | null
    | undefined;
  threadManager: IThreadManager;
}

interface Result {
  effectivePrompt: string;
  effectiveSessionId: string | undefined;
  needsRecovery: boolean;
  /** Images of the interrupted request the rebuilt history only names; sent again with the prompt. */
  recoveredImages: ImageAttachment[];
}

/** Why an auto-resumed thread is restarted from its stored history. */
export const INTERRUPTED_BEFORE_SESSION = 'interrupted-before-session';

/**
 * The recovery reason to set before the runner auto-resumes a thread its
 * restart interrupted. A thread with no session id was interrupted before its
 * agent reported one: resuming it with `continue` alone would start a fresh
 * agent that never saw the user's request, so its history is rebuilt instead.
 * A thread that already has a session or a recovery reason needs nothing.
 */
export function autoResumeRecoveryReason(
  thread: { sessionId?: string | null; contextRecoveryReason?: string | null } | null | undefined,
): string | null {
  if (!thread || thread.sessionId || thread.contextRecoveryReason) return null;
  return INTERRUPTED_BEFORE_SESSION;
}

/**
 * Prepend the rebuilt context to the prompt and clear the session id, so the
 * orchestrator starts a fresh agent run, when the thread needs context
 * recovery (post-merge, model/provider change, or an interrupted start).
 *
 * Pulled out of agent-lifecycle so the parent doesn't import
 * thread-context-builder directly.
 */
export async function recoverThreadContext({
  threadId,
  prompt,
  thread,
  threadManager,
}: Args): Promise<Result> {
  let effectivePrompt = prompt;
  let effectiveSessionId = thread?.sessionId ?? undefined;
  let recoveredImages: ImageAttachment[] = [];
  const needsRecovery = await needsContextRecovery(threadId);

  if (needsRecovery) {
    const recoveryReason = thread?.contextRecoveryReason ?? 'post-merge';
    log.info('Thread needs context recovery', {
      namespace: 'agent',
      threadId,
      isPostMerge: !!thread?.mergedAt,
      reason: recoveryReason,
    });
    const recovery = await buildThreadRecovery(threadId);
    if (recovery) {
      effectivePrompt = `${recovery.context}\n\nUSER (new message):\n${prompt}`;
      recoveredImages = recovery.images;
    }
    // The reason stays until the new agent reports its session
    // (`handleSystemInit` clears it): a start that fails before then (a usage
    // limit, a launch error) leaves the next start rebuilding the history too,
    // never a fresh agent that saw only the latest message.
    await threadManager.updateThread(threadId, { sessionId: null });
    effectiveSessionId = undefined;
  }

  return { effectivePrompt, effectiveSessionId, needsRecovery, recoveredImages };
}

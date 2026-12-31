/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * Which thread an agent's tool may change for its owner, decided from the
 * stored rows (`funny_thread_set_stage`, `funny_remove_queued_message`):
 *
 * - the asking runner must run the sending thread (`canRunnerActOnThread`), and
 *   the owner is that thread's owner as stored, never the model;
 * - the sending thread must pass the owner tools' rule as a write
 *   (`ownerToolAccess`): no sandbox, read-only, scratch or factory thread, and
 *   none shared for steering;
 * - the target must be a thread of the same owner: another user's thread,
 *   shared or not, reads as not found, like a missing id. The asking runner must
 *   be allowed to act on it too (a dedicated runner's project scope);
 * - an archived, read-only or external thread is refused.
 */

import { err, ok, type Result } from 'neverthrow';

import { repos } from '../db/repos.js';
import type { threads } from '../db/schema.js';
import { canRunnerActOnThread } from './data-scope.js';
import {
  loadThreadRow,
  ownerToolAccess,
  type OwnerToolWords,
  type ToolThread,
} from './factory/engine/index.js';
import { sandboxThreadOfRunner } from './runner-scope.js';
import { lineHasSteerShare } from './thread-lineage.js';
import { threadIdOfTarget } from './thread-messages/thread-message-service.js';

type ThreadRow = typeof threads.$inferSelect;

export interface AgentThreadRequest {
  runnerId: string;
  /** The asking runner's owner, from the runner's session. */
  runnerOwnerId: string | null;
  /** The thread the agent runs in. */
  threadId: string;
  /** A thread id or a funny link to one. */
  target: string;
}

export interface AgentThreadError {
  kind: 'refused' | 'not-found' | 'invalid' | 'storage';
  message: string;
}

/** How a tool's refusals are worded. */
export interface AgentThreadWords extends OwnerToolWords {
  /** What an agent cannot do to the target: "an agent cannot <change>". */
  change: string;
}

export interface AgentThreadTargetDeps {
  canRunnerActOnThread: (
    runnerId: string,
    ownerId: string | null,
    threadId: string,
  ) => Promise<boolean>;
  loadThread: (id: string) => Promise<ThreadRow | null | undefined>;
  /** The facts of the sending thread the owner tools' rule reads. */
  loadToolThread: (threadId: string) => Promise<ToolThread | null>;
  sandboxThreadOfRunner: (runnerId: string) => Promise<string | null>;
  hasSteerShare: (threadId: string) => Promise<boolean>;
}

const notFound = (id: string): AgentThreadError => ({
  kind: 'not-found',
  message: `Thread ${id} was not found.`,
});
export const refused = (message: string): AgentThreadError => ({ kind: 'refused', message });

/** Why an agent may not change the target thread, or null. */
function targetRefusal(target: ThreadRow, change: string): string | null {
  if (target.archived) return `That thread is archived; an agent cannot ${change}.`;
  if (target.readOnly) return `That thread is read-only; an agent cannot ${change}.`;
  if (target.provider === 'external' || target.createdBy === 'external') {
    return `That thread is an external session funny does not run; an agent cannot ${change}.`;
  }
  return null;
}

/** Why the sending thread's agent may not act for its owner, or null. */
async function senderRefusal(
  deps: AgentThreadTargetDeps,
  input: AgentThreadRequest,
  ownerId: string,
  words: OwnerToolWords,
): Promise<string | null> {
  const [thread, boundThread, steerShared] = await Promise.all([
    deps.loadToolThread(input.threadId),
    deps.sandboxThreadOfRunner(input.runnerId),
    deps.hasSteerShare(input.threadId),
  ]);
  const facts = { runnerOwnerId: ownerId, sandboxRunner: boundThread !== null, steerShared };
  return ownerToolAccess(thread, true, facts, words);
}

/** The sending thread and the target, when the agent may change the target. */
export async function loadAgentThreadTarget(
  deps: AgentThreadTargetDeps,
  input: AgentThreadRequest,
  words: AgentThreadWords,
): Promise<Result<{ sender: ThreadRow; target: ThreadRow }, AgentThreadError>> {
  const targetId = threadIdOfTarget(input.target);
  if (!targetId) return err(notFound(input.target.trim()));
  const runs = await deps.canRunnerActOnThread(input.runnerId, input.runnerOwnerId, input.threadId);
  const sender = runs ? await deps.loadThread(input.threadId) : null;
  if (!sender) return err(refused('This runner does not run the sending thread.'));
  const denied = await senderRefusal(deps, input, sender.userId, words);
  if (denied) return err(refused(denied));
  const target = await deps.loadThread(targetId);
  // Another user's thread, shared or not, reads as not found.
  if (!target || target.userId !== sender.userId) return err(notFound(targetId));
  // A runner acts only on the threads in its scope, whichever thread asked.
  if (!(await deps.canRunnerActOnThread(input.runnerId, input.runnerOwnerId, targetId))) {
    return err(refused('This runner may not act on that thread.'));
  }
  const why = targetRefusal(target, words.change);
  return why ? err(refused(why)) : ok({ sender, target });
}

const threadRepo = repos.threads();

/** The process's checks, on the server's database. */
export const agentThreadTargetDeps: AgentThreadTargetDeps = {
  canRunnerActOnThread,
  loadThread: (id) => threadRepo.getThread(id),
  loadToolThread: loadThreadRow,
  sandboxThreadOfRunner,
  hasSteerShare: lineHasSteerShare,
};

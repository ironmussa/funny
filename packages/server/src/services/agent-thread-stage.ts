/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * An agent moves one of its owner's threads to another kanban stage
 * (`funny_thread_set_stage`, data operation `data:set_thread_stage`).
 *
 * Every decision is the server's, from the stored rows:
 *
 * - the asking runner must run the sending thread (`canRunnerActOnThread`), and
 *   the owner is that thread's owner as stored, never the model;
 * - the target must be a thread of the same owner: another user's thread,
 *   shared or not, reads as not found, like a missing id. The asking runner must
 *   be allowed to act on it too (a dedicated runner's project scope);
 * - the sending thread must pass the owner tools' rule as a write
 *   (`ownerToolAccess`): no sandbox, read-only, scratch or factory thread, and
 *   none shared for steering;
 * - an archived, read-only or external thread is refused;
 * - the stage must be one of `THREAD_STAGE_VALUES` except `archived`: archiving
 *   may remove a worktree and its branch, so only a person does it;
 * - the move goes through `ThreadsPort.setStage` (stage written, stage history
 *   recorded, `thread:stage-changed` sent to the owner). A move to `done` may
 *   remove the worktree when the owner's settings say so, but its branch only
 *   when it is merged or empty (`keepUnmergedBranch`). A no-op move answers
 *   success and writes nothing.
 */

import type { PortResult } from '@funny/api';
import type { Thread, ThreadStage } from '@funny/shared';
import { AGENT_THREAD_STAGES } from '@funny/shared/contracts/threads';
import { err, ok, type Result } from 'neverthrow';

import { repos } from '../db/repos.js';
import type { threads } from '../db/schema.js';
import { log } from '../lib/logger.js';
import { toThread } from '../lib/thread-response.js';
import { createThreadsPort } from '../trpc/ports/threads.js';
import { canRunnerActOnThread } from './data-scope.js';
import {
  loadThreadRow,
  ownerToolAccess,
  type OwnerToolWords,
  type ToolThread,
} from './factory/engine/index.js';
import type { BrowserEventSink } from './runner-ports.js';
import { sandboxThreadOfRunner } from './runner-scope.js';
import type { RunnerPorts } from './runner-thread-launcher.js';
import { lineHasSteerShare } from './thread-lineage.js';
import { threadIdOfTarget } from './thread-messages/thread-message-service.js';

type ThreadRow = typeof threads.$inferSelect;

/** The stages an agent may move a thread to: every one but `archived`. */
const AGENT_SETTABLE_STAGES: readonly ThreadStage[] = AGENT_THREAD_STAGES;

const STAGE_TOOL_WORDS: OwnerToolWords = {
  tools: 'The stage tool',
  factoryThread: "A thread the factory started cannot move its owner's threads.",
  steerShared:
    'This thread is shared for steering, so its agent cannot move threads. Use the board.',
};

export interface SetThreadStageRequest {
  runnerId: string;
  /** The asking runner's owner, from the runner's session. */
  runnerOwnerId: string | null;
  /** The thread the agent runs in. */
  threadId: string;
  /** A thread id or a funny link to one. */
  target: string;
  stage: string;
}

export interface ThreadStageMoved {
  threadId: string;
  title: string;
  fromStage: string;
  toStage: string;
  changed: boolean;
}

export interface ThreadStageError {
  kind: 'refused' | 'not-found' | 'invalid' | 'storage';
  message: string;
}

export interface AgentThreadStageDeps {
  canRunnerActOnThread: (
    runnerId: string,
    ownerId: string | null,
    threadId: string,
  ) => Promise<boolean>;
  loadThread: (id: string) => Promise<ThreadRow | null | undefined>;
  /** The kanban's stage writer (`ThreadsPort.setStage`). */
  setStage: (
    userId: string,
    thread: Thread,
    stage: ThreadStage,
    reason?: string,
  ) => PortResult<Thread>;
  /** The facts of the sending thread the owner tools' rule reads. */
  loadToolThread: (threadId: string) => Promise<ToolThread | null>;
  sandboxThreadOfRunner: (runnerId: string) => Promise<string | null>;
  hasSteerShare: (threadId: string) => Promise<boolean>;
}

const notFound = (id: string): ThreadStageError => ({
  kind: 'not-found',
  message: `Thread ${id} was not found.`,
});
const refused = (message: string): ThreadStageError => ({ kind: 'refused', message });

function isSettableStage(stage: string): stage is ThreadStage {
  return AGENT_SETTABLE_STAGES.some((allowed) => allowed === stage);
}

/** Why the target thread's stage may not be changed by an agent, or null. */
function targetRefusal(target: ThreadRow): string | null {
  if (target.archived) {
    return 'That thread is archived; an agent cannot move an archived thread.';
  }
  if (target.readOnly) return 'That thread is read-only; an agent cannot move it.';
  if (target.provider === 'external' || target.createdBy === 'external') {
    return 'That thread is an external session funny does not run; an agent cannot move it.';
  }
  return null;
}

/** The stage and target id the request names, or why they are refused. */
function parseRequest(
  input: SetThreadStageRequest,
): Result<{ stage: ThreadStage; targetId: string }, ThreadStageError> {
  const stage = input.stage.trim();
  if (stage === 'archived') {
    return err(refused('An agent cannot archive a thread. Ask the user to archive it.'));
  }
  if (!isSettableStage(stage)) {
    return err({
      kind: 'invalid',
      message: `Unknown stage "${stage}". Use one of: ${AGENT_SETTABLE_STAGES.join(', ')}.`,
    });
  }
  const targetId = threadIdOfTarget(input.target);
  return targetId ? ok({ stage, targetId }) : err(notFound(input.target.trim()));
}

/** Why the sending thread's agent may not act for its owner, or null. */
async function senderRefusal(
  deps: AgentThreadStageDeps,
  input: SetThreadStageRequest,
  ownerId: string,
): Promise<string | null> {
  const [thread, boundThread, steerShared] = await Promise.all([
    deps.loadToolThread(input.threadId),
    deps.sandboxThreadOfRunner(input.runnerId),
    deps.hasSteerShare(input.threadId),
  ]);
  const facts = { runnerOwnerId: ownerId, sandboxRunner: boundThread !== null, steerShared };
  return ownerToolAccess(thread, true, facts, STAGE_TOOL_WORDS);
}

/** The sending thread and the target, when the target is the sender's owner's and movable. */
async function loadThreads(
  deps: AgentThreadStageDeps,
  input: SetThreadStageRequest,
  targetId: string,
): Promise<Result<{ sender: ThreadRow; target: ThreadRow }, ThreadStageError>> {
  const runs = await deps.canRunnerActOnThread(input.runnerId, input.runnerOwnerId, input.threadId);
  const sender = runs ? await deps.loadThread(input.threadId) : null;
  if (!sender) return err(refused('This runner does not run the sending thread.'));
  const denied = await senderRefusal(deps, input, sender.userId);
  if (denied) return err(refused(denied));
  const target = await deps.loadThread(targetId);
  // Another user's thread, shared or not, reads as not found.
  if (!target || target.userId !== sender.userId) return err(notFound(targetId));
  // A runner acts only on the threads in its scope, whichever thread asked.
  if (!(await deps.canRunnerActOnThread(input.runnerId, input.runnerOwnerId, targetId))) {
    return err(refused('This runner may not act on that thread.'));
  }
  const why = targetRefusal(target);
  return why ? err(refused(why)) : ok({ sender, target });
}

export function createAgentThreadStage(deps: AgentThreadStageDeps) {
  return async function setThreadStage(
    input: SetThreadStageRequest,
  ): Promise<Result<ThreadStageMoved, ThreadStageError>> {
    const parsed = parseRequest(input);
    if (parsed.isErr()) return err(parsed.error);
    const { stage, targetId } = parsed.value;
    const loaded = await loadThreads(deps, input, targetId);
    if (loaded.isErr()) return err(loaded.error);
    const { sender, target } = loaded.value;

    const fromStage = target.stage;
    const moved = { threadId: target.id, title: target.title, fromStage, toStage: stage };
    if (fromStage === stage) return ok({ ...moved, changed: false });

    const reason = `agent in thread ${sender.id}`;
    const written = await deps.setStage(sender.userId, toThread(target), stage, reason);
    if (written.isErr()) return err({ kind: 'storage', message: written.error.message });
    log.info('Thread stage set by an agent', {
      namespace: 'agent-thread-stage',
      fromThreadId: sender.id,
      threadId: target.id,
      fromStage,
      toStage: stage,
    });
    return ok({ ...moved, changed: true });
  };
}

let browserEvents: BrowserEventSink | undefined;
let runnerPorts: RunnerPorts | undefined;

/**
 * Give the stage tool the server's browser events and runner ports, at
 * start (a move to Done may remove the thread's worktree on its runner).
 */
export function configureAgentThreadStage(deps: {
  browserEvents?: BrowserEventSink;
  ports?: RunnerPorts;
}): void {
  browserEvents = deps.browserEvents;
  runnerPorts = deps.ports;
}

const threadRepo = repos.threads();

/** The process's stage tool, on the server's database and browser events. */
export const setThreadStageForAgent = createAgentThreadStage({
  canRunnerActOnThread,
  loadThread: (id) => threadRepo.getThread(id),
  // Read at call time: the port is built after `configureAgentThreadStage`.
  setStage: (userId, thread, stage, reason) =>
    createThreadsPort(browserEvents, { runnerPorts, keepUnmergedBranch: true }).setStage(
      userId,
      thread,
      stage,
      reason,
    ),
  loadToolThread: loadThreadRow,
  sandboxThreadOfRunner,
  hasSteerShare: lineHasSteerShare,
});

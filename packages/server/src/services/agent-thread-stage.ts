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
 * - which thread it may be is `agent-thread-target.ts`'s;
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

import { log } from '../lib/logger.js';
import { toThread } from '../lib/thread-response.js';
import { createThreadsPort } from '../trpc/ports/threads.js';
import {
  agentThreadTargetDeps,
  loadAgentThreadTarget,
  refused,
  type AgentThreadError,
  type AgentThreadRequest,
  type AgentThreadTargetDeps,
  type AgentThreadWords,
} from './agent-thread-target.js';
import type { BrowserEventSink } from './runner-ports.js';
import type { RunnerPorts } from './runner-thread-launcher.js';

/** The stages an agent may move a thread to: every one but `archived`. */
const AGENT_SETTABLE_STAGES: readonly ThreadStage[] = AGENT_THREAD_STAGES;

const STAGE_TOOL_WORDS: AgentThreadWords = {
  tools: 'The stage tool',
  factoryThread: "A thread the factory started cannot move its owner's threads.",
  steerShared:
    'This thread is shared for steering, so its agent cannot move threads. Use the board.',
  change: 'move it',
};

export interface SetThreadStageRequest extends AgentThreadRequest {
  stage: string;
}

export interface ThreadStageMoved {
  threadId: string;
  title: string;
  fromStage: string;
  toStage: string;
  changed: boolean;
}

export interface AgentThreadStageDeps extends AgentThreadTargetDeps {
  /** The kanban's stage writer (`ThreadsPort.setStage`). */
  setStage: (
    userId: string,
    thread: Thread,
    stage: ThreadStage,
    reason?: string,
  ) => PortResult<Thread>;
}

function isSettableStage(stage: string): stage is ThreadStage {
  return AGENT_SETTABLE_STAGES.some((allowed) => allowed === stage);
}

/** The stage the request names, or why it is refused. */
function parseStage(input: SetThreadStageRequest): Result<ThreadStage, AgentThreadError> {
  const stage = input.stage.trim();
  if (stage === 'archived') {
    return err(refused('An agent cannot archive a thread. Ask the user to archive it.'));
  }
  return isSettableStage(stage)
    ? ok(stage)
    : err({
        kind: 'invalid',
        message: `Unknown stage "${stage}". Use one of: ${AGENT_SETTABLE_STAGES.join(', ')}.`,
      });
}

export function createAgentThreadStage(deps: AgentThreadStageDeps) {
  return async function setThreadStage(
    input: SetThreadStageRequest,
  ): Promise<Result<ThreadStageMoved, AgentThreadError>> {
    const parsed = parseStage(input);
    if (parsed.isErr()) return err(parsed.error);
    const stage = parsed.value;
    const loaded = await loadAgentThreadTarget(deps, input, STAGE_TOOL_WORDS);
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

/** The process's stage tool, on the server's database and browser events. */
export const setThreadStageForAgent = createAgentThreadStage({
  ...agentThreadTargetDeps,
  // Read at call time: the port is built after `configureAgentThreadStage`.
  setStage: (userId, thread, stage, reason) =>
    createThreadsPort(browserEvents, { runnerPorts, keepUnmergedBranch: true }).setStage(
      userId,
      thread,
      stage,
      reason,
    ),
});

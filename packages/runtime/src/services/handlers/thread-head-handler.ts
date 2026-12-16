/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: supporting
 * @domain type: handler
 * @domain layer: application
 * @domain consumes: agent:completed, agent:turn-ended
 *
 * Records a worktree thread's branch head at the end of each agent turn
 * (openspec `missing-worktree-state`, design D2): a branch deleted later can
 * then still be told apart (integrated or lost) and recovered.
 */

import { recordThreadHead } from '@funny/core/git';

import type { AgentCompletedEvent, AgentTurnEndedEvent } from '../thread-event-bus.js';
import type { EventHandler, HandlerServiceContext } from './types.js';

type TurnEnd = AgentCompletedEvent | AgentTurnEndedEvent;

/** Only a thread that runs in its own worktree has a branch head to record. */
function hasWorktree(event: TurnEnd): boolean {
  return !!event.worktreePath;
}

async function recordHead(event: TurnEnd, ctx: HandlerServiceContext): Promise<void> {
  if (!event.worktreePath) return;
  const recorded = await recordThreadHead(event.worktreePath, event.threadId);
  if (recorded.isErr()) {
    ctx.log(`Could not record the head of thread ${event.threadId}: ${recorded.error.message}`);
  }
}

export const recordThreadHeadOnCompletedHandler: EventHandler<'agent:completed'> = {
  name: 'record-thread-head-on-agent-completed',
  event: 'agent:completed',
  filter: hasWorktree,
  action: recordHead,
};

export const recordThreadHeadOnTurnEndedHandler: EventHandler<'agent:turn-ended'> = {
  name: 'record-thread-head-on-agent-turn-ended',
  event: 'agent:turn-ended',
  filter: hasWorktree,
  action: recordHead,
};

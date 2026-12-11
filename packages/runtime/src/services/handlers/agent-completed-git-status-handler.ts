/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: handler
 * @domain layer: application
 * @domain consumes: agent:completed, agent:turn-ended
 * @domain emits: git:status
 */

import { emitGitStatusForThread } from '../../utils/git-status-helpers.js';
import type { AgentCompletedEvent, AgentTurnEndedEvent } from '../thread-event-bus.js';
import type { EventHandler } from './types.js';

export const agentCompletedGitStatusHandler: EventHandler<'agent:completed'> = {
  name: 'refresh-git-status-on-agent-completed',
  event: 'agent:completed',

  async action(event: AgentCompletedEvent, ctx) {
    ctx.log(`Refreshing git status after agent ${event.status} for thread ${event.threadId}`);
    await emitGitStatusForThread(event, ctx);
  },
};

/** A turn that ended while a command holds the thread changed the working tree too. */
export const agentTurnEndedGitStatusHandler: EventHandler<'agent:turn-ended'> = {
  name: 'refresh-git-status-on-agent-turn-ended',
  event: 'agent:turn-ended',

  async action(event: AgentTurnEndedEvent, ctx) {
    ctx.log(`Refreshing git status after a held turn of thread ${event.threadId}`);
    await emitGitStatusForThread(event, ctx);
  },
};

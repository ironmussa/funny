/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: handler
 * @domain layer: application
 * @domain consumes: thread:created, thread:deleted, agent:started, agent:completed
 *
 * Manages git file-system watcher lifecycle:
 * - Starts watching when a thread is created or an agent run starts
 * - Stops watching when a thread is deleted or an agent run completes
 *
 * Here only threads with an active agent run are registered: registering every
 * completed / idle one caused a thundering-herd problem in projects with
 * hundreds of threads. The idle threads open on a screen are registered by
 * `open-checkout-leases.ts`.
 */

import { forgetThread, startWatching, stopWatching } from '../git-watcher-service.js';
import type {
  ThreadCreatedEvent,
  ThreadDeletedEvent,
  AgentStartedEvent,
  AgentCompletedEvent,
} from '../thread-event-bus.js';
import type { EventHandler } from './types.js';

export const gitWatcherStartHandler: EventHandler<'thread:created'> = {
  name: 'git-watcher-start-on-thread-created',
  event: 'thread:created',

  async action(event: ThreadCreatedEvent, ctx) {
    // Always use the project path (where .git/ lives), not the worktree path
    const project = await ctx.getProject(event.projectId);
    if (!project) return;
    await startWatching(
      event.projectId,
      project.path,
      event.threadId,
      event.userId,
      event.worktreePath ?? null,
    );
  },
};

export const gitWatcherStopHandler: EventHandler<'thread:deleted'> = {
  name: 'git-watcher-stop-on-thread-deleted',
  event: 'thread:deleted',

  action(event: ThreadDeletedEvent) {
    forgetThread(event.projectId, event.threadId);
  },
};

export const gitWatcherStartOnAgentStartHandler: EventHandler<'agent:started'> = {
  name: 'git-watcher-start-on-agent-started',
  event: 'agent:started',

  async action(event: AgentStartedEvent, ctx) {
    const project = await ctx.getProject(event.projectId);
    if (!project) return;
    await startWatching(
      event.projectId,
      project.path,
      event.threadId,
      event.userId,
      event.worktreePath ?? null,
    );
  },
};

export const gitWatcherStopOnAgentCompletedHandler: EventHandler<'agent:completed'> = {
  name: 'git-watcher-stop-on-agent-completed',
  event: 'agent:completed',

  action(event: AgentCompletedEvent) {
    // Waiting status means the agent will resume — keep watching
    // The type lists only terminal statuses; compare as a plain string so a
    // `waiting` completion (the agent will resume) is still recognized.
    const status: string = event.status;
    if (status === 'waiting') return;
    stopWatching(event.projectId, event.threadId);
  },
};

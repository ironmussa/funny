/**
 * @domain subdomain: Browser Automation
 * @domain subdomain-type: supporting
 * @domain type: handler
 * @domain layer: application
 * @domain consumes: thread:deleted, thread:stage-changed
 *
 * Closes a thread's browser session when the thread is deleted or archived,
 * so its Chromium tab does not linger until the idle timeout. Deleting also
 * revokes the thread's tokens for funny's MCP servers (`agent-mcp-http.ts`) and
 * the `funny-artifact` command; archiving revokes the MCP token when no agent
 * process of the thread is alive. A live process keeps the token it was spawned
 * with (a follow-up may reuse it), and the next spawn is granted a new one.
 */

import { revokeArtifactCommand } from '../agent-artifact-command.js';
import { revokeAgentMcpHttp } from '../agent-mcp-http.js';
import { isAgentRunning } from '../agent-runner-control.js';
import { revokeWalkthroughCommand } from '../agent-walkthrough-command.js';
import { browserSessionManager } from '../browser-session-manager.js';
import type { ThreadDeletedEvent, ThreadStageChangedEvent } from '../thread-event-bus.js';
import type { EventHandler } from './types.js';

export const browserSessionThreadDeletedHandler: EventHandler<'thread:deleted'> = {
  name: 'browser-session-close-on-thread-deleted',
  event: 'thread:deleted',

  action(event: ThreadDeletedEvent) {
    revokeAgentMcpHttp(event.threadId);
    revokeArtifactCommand(event.threadId);
    revokeWalkthroughCommand(event.threadId);
    return browserSessionManager.closeForThread(event.userId, event.threadId);
  },
};

/** Whether the thread has a live agent process; unknown counts as live. */
function agentProcessAlive(threadId: string): boolean {
  try {
    return isAgentRunning(threadId);
  } catch {
    return true; // no runner registered: keep the grant
  }
}

export function createBrowserSessionThreadArchivedHandler(
  isAgentAlive: (threadId: string) => boolean = agentProcessAlive,
): EventHandler<'thread:stage-changed'> {
  return {
    name: 'browser-session-close-on-thread-archived',
    event: 'thread:stage-changed',
    filter: (event: ThreadStageChangedEvent) => event.toStage === 'archived',

    action(event: ThreadStageChangedEvent) {
      if (!isAgentAlive(event.threadId)) revokeAgentMcpHttp(event.threadId);
      return browserSessionManager.closeForThread(event.userId, event.threadId);
    },
  };
}

export const browserSessionThreadArchivedHandler = createBrowserSessionThreadArchivedHandler();

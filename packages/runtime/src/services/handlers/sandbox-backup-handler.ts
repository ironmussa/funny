/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: handler
 * @domain layer: application
 * @domain consumes: agent:started, agent:completed, agent:turn-ended
 *
 * Copies a sandbox thread's work to its GitHub repository at the end of each
 * turn, and at intervals while its agent runs (`sandbox-backup.ts`).
 */

import { sandboxBackups } from '../sandbox-backup.js';
import { isSandboxRunner } from '../sandbox-runner.js';
import type { AgentStartedEvent } from '../thread-event-bus.js';
import type { EventHandler } from './types.js';

type Turn = Pick<AgentStartedEvent, 'threadId' | 'projectId' | 'userId' | 'cwd'>;

/** Only the project checkout of a sandbox: a scratch thread has no repository. */
const inSandboxCheckout = (event: Turn) => isSandboxRunner() && !!event.projectId && !!event.cwd;

const targetOf = ({ threadId, userId, cwd }: Turn) => ({ threadId, userId, cwd: cwd ?? '' });

export const sandboxBackupOnStartedHandler: EventHandler<'agent:started'> = {
  name: 'watch-sandbox-work-on-agent-started',
  event: 'agent:started',
  filter: inSandboxCheckout,
  action: (event) => sandboxBackups.watch(targetOf(event)),
};

export const sandboxBackupOnCompletedHandler: EventHandler<'agent:completed'> = {
  name: 'backup-sandbox-work-on-agent-completed',
  event: 'agent:completed',
  filter: inSandboxCheckout,
  action: async (event) => {
    sandboxBackups.unwatch(event.threadId);
    await sandboxBackups.backup(targetOf(event));
  },
};

export const sandboxBackupOnTurnEndedHandler: EventHandler<'agent:turn-ended'> = {
  name: 'backup-sandbox-work-on-agent-turn-ended',
  event: 'agent:turn-ended',
  filter: inSandboxCheckout,
  action: async (event) => {
    await sandboxBackups.backup(targetOf(event));
  },
};

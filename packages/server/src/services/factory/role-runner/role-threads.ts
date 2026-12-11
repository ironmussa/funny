/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: port
 * @domain layer: application
 *
 * The threads a read-only factory role runs on (openspec factory-role-runner,
 * D2): the one port of the role runner. Two adapters implement it: the
 * runner adapter (threads on the enabler's runner, built in `engine`, which
 * owns the waits, follow-ups and cleanups) and the fake in `testing.ts`.
 */

import type { Result } from 'neverthrow';

import type { RoleAgent } from './role-launch.js';

/** How a role thread ended, as far as the role runner reads it. */
export interface RoleThreadEnd {
  status:
    | 'completed'
    | 'failed'
    | 'stopped'
    | 'interrupted'
    | 'missing'
    | 'stale'
    | 'cancelled'
    | 'idle';
  /** The agent's last message, for a completed thread. */
  output?: string;
  /** Why the wait ended without completing, when known. */
  reason?: string;
}

/** Wait for the turn a follow-up started, not the one before it. */
export interface RoleWaitAfter {
  completedAt: string | null;
  /** When the follow-up was sent: the stale limit counts from here. */
  sentAt: string;
}

/** Where a role thread runs. */
export type RoleThreadMode = 'local' | 'worktree' | 'sandbox';

/**
 * The launch body of a read-only role thread. `readOnly` is a literal: no
 * request turns it off. The issue's text, when the role needs it, is in
 * `roleInputs`, never in the prompt. A type, not an interface: the launcher
 * takes it as a plain record.
 */
export type RoleLaunchBody = {
  projectId: string;
  title: string;
  mode: RoleThreadMode;
  baseBranch?: string;
  baseFromRemote?: boolean;
  source: 'factory';
  readOnly: true;
  permissionMode: 'plan';
  disallowedTools: string[];
  provider?: string;
  model?: string;
  effort?: string;
  roleInputs?: Record<string, string>;
  prompt: string;
};

export interface RoleThreads {
  /** Start a thread; its id, or why there is none. */
  launch(
    body: RoleLaunchBody,
  ): Promise<Result<{ threadId: string | undefined }, { message: string }>>;
  /** The newest role thread titled with `prefix` since `since`, or null. */
  find(prefix: string, since: string): Promise<string | null>;
  /** Wait until the thread's turn ends (or `signal` aborts). */
  wait(threadId: string, signal: AbortSignal, after?: RoleWaitAfter): Promise<RoleThreadEnd>;
  /**
   * The thread's stored status, or null when it no longer exists. Read only
   * by `poll` (a thread read on a later tick); a role that waits needs none.
   */
  status?(threadId: string): Promise<string | null>;
  /** The thread's final assistant message now. */
  finalMessage(threadId: string): Promise<string | null>;
  /** Absent: a role on these threads cannot be asked again. */
  followUp?: {
    send(threadId: string, content: string): Promise<Result<void, string>>;
    completedAt(threadId: string): Promise<string | null>;
  };
  /** Stop a thread whose answer nobody will read. */
  abandon?(threadId: string): Promise<void>;
  /** Free the checkout of a role whose answer is stored (the thread and its messages stay). */
  release?(threadId: string): Promise<void>;
  /** Note the thread on the run as soon as it runs, before its answer, with its resolved agent when launched here. */
  noted?(threadId: string, agent?: RoleAgent): Promise<void>;
}

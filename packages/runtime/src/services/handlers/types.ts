/**
 * @domain subdomain: Shared Kernel
 * @domain type: port
 * @domain layer: domain
 *
 * Generic interface for self-describing, declarative event handlers.
 */

import type { GitStatusSummary, StatusSummaryOptions } from '@funny/core/git';
import type { GitSyncState, ImageAttachment } from '@funny/shared';
import type { DomainError } from '@funny/shared/errors';
import type { ResultAsync } from 'neverthrow';

import type {
  EnqueueMessageInput,
  RuntimeThreadUpdate,
  ThreadEventData,
} from '../server-interfaces.js';
import type { ThreadEventMap } from '../thread-event-bus.js';

/** Queued follow-up message entry (inlined from deleted message-queue module). */
// The server's row (`message-queue-repository.ts`) as the runner receives it; the runner cannot import server types.
// fallow-ignore-next-line code-duplication
interface QueueEntry {
  id: string;
  threadId: string;
  content: string;
  provider: string | null;
  model: string | null;
  permissionMode: string | null;
  images: string | null;
  allowedTools: string | null;
  disallowedTools: string | null;
  fileReferences: string | null;
  /** A message from another thread (`ThreadMessageDelivery` JSON); absent on older rows. */
  threadMessage?: string | null;
  /** `wake`: funny queued it for the agent. */
  origin?: string | null;
  sortOrder: number;
  /** 1 when the owner sends it now; absent from an older server. */
  sendNow?: number;
  createdAt: string;
}

/** The first queued message as the server answers a peek. */
type QueueHead = QueueEntry & { queuePaused?: boolean };

interface HandlerThread {
  id: string;
  projectId: string;
  userId: string;
  status?: string | null;
  stage?: string | null;
  model?: string | null;
  provider?: string | null;
  permissionMode?: string | null;
  branch?: string | null;
  baseBranch?: string | null;
  worktreePath?: string | null;
  mergedAt?: string | null;
  isScratch?: boolean | null;
  mode?: string | null;
}

interface HandlerProject {
  id: string;
  path: string;
  followUpMode?: string;
}

// ── Service Context ─────────────────────────────────────────────

/**
 * Injected into every handler action. Decouples handlers from
 * concrete module imports — handlers never import thread-manager,
 * agent-runner, etc. directly.
 */
export interface HandlerServiceContext {
  // Thread operations
  getThread(id: string): HandlerThread | undefined | Promise<HandlerThread | undefined>;
  updateThread(id: string, updates: RuntimeThreadUpdate): void | Promise<void>;
  insertComment(data: {
    threadId: string;
    userId: string;
    source: string;
    content: string;
  }): any | Promise<any>;

  // Project operations
  getProject(id: string): HandlerProject | undefined | Promise<HandlerProject | undefined>;

  // WebSocket
  emitToUser(userId: string, event: any): void;
  broadcast(event: any): void;

  // Agent
  startAgent(
    threadId: string,
    prompt: string,
    cwd: string,
    model?: string,
    permissionMode?: string,
    images?: ImageAttachment[],
    disallowedTools?: string[],
    allowedTools?: string[],
    provider?: string,
    skipMessageInsert?: boolean,
  ): ResultAsync<void, DomainError>;
  /** Save a user message as written by `author` (a message from another thread). */
  insertMessage(data: {
    threadId: string;
    role: 'user';
    content: string;
    author: string;
    model?: string | null;
    permissionMode?: string | null;
  }): string | Promise<string>;

  // Git
  getGitStatusSummary(
    cwd: string,
    baseBranch?: string,
    mainRepoPath?: string,
    options?: StatusSummaryOptions,
  ): ResultAsync<GitStatusSummary, DomainError>;
  deriveGitSyncState(summary: GitStatusSummary): GitSyncState;

  // Thread events
  saveThreadEvent(threadId: string, type: string, data: ThreadEventData): Promise<void>;

  // Message queue
  dequeueMessage(threadId: string): QueueEntry | null | Promise<QueueEntry | null>;
  enqueueMessage(threadId: string, entry: EnqueueMessageInput): Promise<QueueEntry>;
  queueCount(threadId: string): number | Promise<number>;
  /** The message that leaves next, and whether the owner paused the queue. */
  peekMessage(
    threadId: string,
  ): QueueHead | null | undefined | Promise<QueueHead | null | undefined>;

  // Background commands (funny_run_command)
  /** Whether one of the thread's background commands is still running: its queue then waits. */
  hasRunningJob(threadId: string): Promise<boolean>;
  /** Whether a turn of the thread's agent is open or starting (`isTurnOpen`). */
  isTurnOpen(threadId: string): boolean;

  // Logging
  log(message: string): void;
}

// ── Event Handler ───────────────────────────────────────────────

/**
 * A declarative, self-describing event handler.
 *
 * Generic over K (the event name) so that filter/action receive
 * the correct typed payload at compile time.
 */
export interface EventHandler<K extends keyof ThreadEventMap = keyof ThreadEventMap> {
  /** Unique name for logging/debugging */
  name: string;

  /** Which ThreadEventBus event this handler listens to */
  event: K;

  /** Optional predicate — return true to run the action. If omitted, action always runs. */
  filter?: (
    payload: Parameters<ThreadEventMap[K]>[0],
    ctx: HandlerServiceContext,
  ) => boolean | Promise<boolean>;

  /** The action to perform. Receives the typed event payload and the service context. */
  action: (
    payload: Parameters<ThreadEventMap[K]>[0],
    ctx: HandlerServiceContext,
  ) => void | Promise<void>;
}

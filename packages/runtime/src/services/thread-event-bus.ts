/**
 * @domain subdomain: Shared Kernel
 * @domain type: event-bus
 * @domain layer: infrastructure
 * @domain emits: thread:created, thread:stage-changed, thread:deleted, agent:started, agent:completed, agent:turn-ended, git:changed, git:committed, git:pushed, git:merged, git:staged, git:unstaged, git:reverted, git:pulled, git:stashed, git:stash-popped, git:reset-soft
 *
 * Server-side lifecycle event bus for thread/agent/git events.
 */

import { EventEmitter } from 'events';

import type { ThreadStage, ThreadStatus, AgentProvider, AgentModel } from '@funny/shared';

// ── Event payloads ────────────────────────────────────────────────

export interface ThreadLifecycleContext {
  threadId: string;
  projectId: string;
  userId: string;
  worktreePath: string | null;
  cwd: string;
}

export interface ThreadCreatedEvent extends ThreadLifecycleContext {
  stage: ThreadStage;
  status: ThreadStatus;
  initialPrompt?: string;
}

export interface ThreadStageChangedEvent extends ThreadLifecycleContext {
  fromStage: ThreadStage | null;
  toStage: ThreadStage;
}

export interface ThreadDeletedEvent {
  threadId: string;
  /** Empty string `''` for scratch threads (no project). */
  projectId: string;
  userId: string;
  worktreePath?: string | null;
}

export interface AgentStartedEvent extends Partial<ThreadLifecycleContext> {
  threadId: string;
  projectId: string;
  userId: string;
  model?: AgentModel;
  provider?: AgentProvider;
}

export interface AgentCompletedEvent extends ThreadLifecycleContext {
  status: 'completed' | 'failed' | 'stopped';
  cost: number;
  /** Why the agent ended without a result (`agent:error`). */
  error?: string;
}

/**
 * An agent's turn ended while a command of its thread still runs: the turn is
 * over, the run is not (openspec `thread-running-while-command-holds`). The
 * thread stays `running`, and `agent:completed` follows at the run's real end.
 * For listeners of the turn (git status, the run's span); the ones of the run
 * (the queue, pipelines, comments, the git watcher) listen to `agent:completed`.
 */
export type AgentTurnEndedEvent = ThreadLifecycleContext;

/**
 * A thread's background command (`funny_run_command`) stopped holding a thread
 * that had already ended (the user's Stop ends the thread and cancels its
 * commands): the follow-ups queued while it ran are then sent (openspec
 * `job-check-ins`). A held thread that ends with its command emits
 * `agent:completed` instead.
 */
export interface JobsSettledEvent {
  threadId: string;
}

/**
 * A follow-up was queued for a running turn. The turn may have ended between
 * the decision to queue and the queue write, with the queue found empty by
 * its drain: the queue is then drained now (a lost wake-up otherwise).
 */
export interface FollowUpQueuedEvent {
  threadId: string;
}

/**
 * The owner lets a paused queue go on, or sends one queued message now
 * (`sendNow`; the server marked it, so it is the queue's first).
 */
export interface QueueRunEvent {
  threadId: string;
  sendNow: boolean;
}

export interface GitChangedEvent extends Partial<ThreadLifecycleContext> {
  threadId: string;
  projectId: string;
  userId: string;
  cwd: string;
  toolName: string;
}

export interface GitCommittedEvent {
  threadId: string;
  userId: string;
  projectId: string;
  message: string;
  amend?: boolean;
  cwd: string;
  /** SHA of the newly created commit (when available) */
  commitSha?: string;
  /** Set to true when this commit was made by a pipeline corrector agent */
  isPipelineCommit?: boolean;
  /** Pipeline run ID if this commit was made by a pipeline */
  pipelineRunId?: string;
  /** Workflow ID for grouping with workflow events in the UI */
  workflowId?: string;
}

export interface GitPushedEvent {
  threadId: string;
  userId: string;
  projectId: string;
  cwd: string;
  /** Workflow ID for grouping with workflow events in the UI */
  workflowId?: string;
}

export interface GitMergedEvent {
  threadId: string;
  userId: string;
  projectId: string;
  sourceBranch: string;
  targetBranch: string;
  output: string;
  cwd?: string;
}

export interface GitStagedEvent {
  threadId: string;
  userId: string;
  projectId: string;
  paths: string[];
  cwd: string;
  /** Workflow ID for grouping with workflow events in the UI */
  workflowId?: string;
}

export interface GitUnstagedEvent {
  threadId: string;
  userId: string;
  projectId: string;
  paths: string[];
  cwd: string;
  /** Workflow ID for grouping with workflow events in the UI */
  workflowId?: string;
}

export interface GitRevertedEvent {
  threadId: string;
  userId: string;
  projectId: string;
  paths: string[];
  cwd: string;
  /** Workflow ID for grouping with workflow events in the UI */
  workflowId?: string;
}

export interface GitPulledEvent {
  threadId: string;
  userId: string;
  projectId: string;
  cwd: string;
  output: string;
}

export interface GitStashedEvent {
  threadId: string;
  userId: string;
  projectId: string;
  cwd: string;
  output: string;
}

export interface GitStashPoppedEvent {
  threadId: string;
  userId: string;
  projectId: string;
  cwd: string;
  output: string;
}

export interface GitResetSoftEvent {
  threadId: string;
  userId: string;
  projectId: string;
  cwd: string;
  output: string;
}

export interface GitHashOperationEvent {
  threadId: string;
  userId: string;
  projectId: string;
  cwd: string;
  hash: string;
  output: string;
}

export interface GitStashDroppedEvent {
  threadId: string;
  userId: string;
  projectId: string;
  cwd: string;
  output: string;
}

// ── Event map ─────────────────────────────────────────────────────

export interface ThreadEventMap {
  'thread:created': (event: ThreadCreatedEvent) => void;
  'thread:stage-changed': (event: ThreadStageChangedEvent) => void;
  'thread:deleted': (event: ThreadDeletedEvent) => void;
  'agent:started': (event: AgentStartedEvent) => void;
  'agent:completed': (event: AgentCompletedEvent) => void;
  'agent:turn-ended': (event: AgentTurnEndedEvent) => void;
  'thread:jobs-settled': (event: JobsSettledEvent) => void;
  'thread:follow-up-queued': (event: FollowUpQueuedEvent) => void;
  'thread:queue-run': (event: QueueRunEvent) => void;
  'git:changed': (event: GitChangedEvent) => void;
  'git:committed': (event: GitCommittedEvent) => void;
  'git:pushed': (event: GitPushedEvent) => void;
  'git:merged': (event: GitMergedEvent) => void;
  'git:staged': (event: GitStagedEvent) => void;
  'git:unstaged': (event: GitUnstagedEvent) => void;
  'git:reverted': (event: GitRevertedEvent) => void;
  'git:pulled': (event: GitPulledEvent) => void;
  'git:stashed': (event: GitStashedEvent) => void;
  'git:stash-popped': (event: GitStashPoppedEvent) => void;
  'git:stash-dropped': (event: GitStashDroppedEvent) => void;
  'git:reset-soft': (event: GitResetSoftEvent) => void;
  'git:checkout': (event: GitHashOperationEvent) => void;
  'git:revert': (event: GitHashOperationEvent) => void;
  'git:reset-hard': (event: GitHashOperationEvent) => void;
}

// ── Typed EventEmitter ────────────────────────────────────────────

export class ThreadEventBus extends EventEmitter {
  override emit<K extends keyof ThreadEventMap>(
    event: K,
    ...args: Parameters<ThreadEventMap[K]>
  ): boolean {
    return super.emit(event, ...args);
  }

  override on<K extends keyof ThreadEventMap>(event: K, listener: ThreadEventMap[K]): this {
    return super.on(event, listener);
  }
}

// Singleton
export const threadEventBus = new ThreadEventBus();

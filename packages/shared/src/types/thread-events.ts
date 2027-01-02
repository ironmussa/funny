// ─── Thread Events ──────────────────────────────────────

export type ThreadEventType =
  | 'git:changed'
  | 'git:commit'
  | 'git:push'
  | 'git:merge'
  | 'git:pr_created'
  | 'git:stage'
  | 'git:unstage'
  | 'git:revert'
  | 'git:pull'
  | 'git:stash'
  | 'git:stash_pop'
  | 'git:reset_soft'
  | 'compact_boundary'
  | 'changed_files_summary'
  | 'turn_outcome'
  | 'workflow:started'
  | 'workflow:completed'
  | 'workflow:hooks'
  | 'workflow:review'
  | 'workflow:fix'
  | 'workflow:precommit_fix'
  | 'pipeline:started'
  | 'pipeline:reviewer_started'
  | 'pipeline:review_verdict'
  | 'pipeline:corrector_started'
  | 'pipeline:fix_applied'
  | 'pipeline:completed'
  | 'pipeline:precommit_hooks'
  | 'pipeline:precommit_fixer_started'
  | 'pipeline:precommit_fixing'
  | 'pipeline:precommit_fixed'
  | 'pipeline:precommit_failed'
  // A sandbox / provider failure the user can act on (thread-sandboxes).
  | 'sandbox:error'
  // A new sandbox took the place of a lost one, with the copy of its work (or none).
  | 'sandbox:recovered'
  // Why the automation run of this thread failed, when the thread itself did not.
  | 'automation:failed'
  // The worktree a new worktree thread was given, as its creation ended.
  | 'worktree:created'
  // A code tour created or updated for this thread.
  | 'code_tour:updated';

/**
 * The prefix of the runner's durable agent events (`agent:tool_output`,
 * `agent:tool_call`, `agent:context_usage`, …). They are not timeline events:
 * the messages and tool calls already hold what they say. The server stores
 * only the terminal ones (`agent:result`, `agent:error`) in `thread_events`
 * (`storesAgentEvent`); a long thread used to have thousands of the others.
 */
const RUNNER_AGENT_EVENT_PREFIX = 'agent:';

/** Whether a stored event type is one of the runner's agent events, not a timeline event. */
export function isRunnerAgentEventType(type: string): boolean {
  return type.startsWith(RUNNER_AGENT_EVENT_PREFIX);
}

/** SQL `LIKE` pattern of the runner's agent event types. */
export const RUNNER_AGENT_EVENT_TYPE_PATTERN = `${RUNNER_AGENT_EVENT_PREFIX}%`;

export interface ThreadEvent {
  id: string;
  threadId: string;
  type: ThreadEventType;
  data: string;
  createdAt: string;
}

/** One setup step of a worktree (checkout, ports, setup commands), as it ended. */
export interface WorktreeCreatedStep {
  label: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  error?: string;
}

/**
 * Persisted payload of a `worktree:created` thread event: the worktree a new
 * worktree thread was given (or why it could not be), with its setup steps.
 * The runner writes it once the preparation ends, so the conversation keeps
 * the card after the live `worktree:setup` steps are gone.
 */
export interface WorktreeCreatedEventData {
  ok: boolean;
  branch: string;
  baseBranch?: string;
  /** Set when the checkout exists. */
  worktreePath?: string;
  steps: WorktreeCreatedStep[];
  /** Why the worktree could not be created. */
  error?: string;
}

/** Persisted payload of a `turn_outcome` thread event: how one user turn's run ended. */
export interface TurnOutcomeEventData {
  userMessageId: string;
  status: 'completed' | 'failed' | 'stopped';
  completedAt: string;
  /** Why the run failed, when its agent could not start or ended without a result. */
  error?: string;
}

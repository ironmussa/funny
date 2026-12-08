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
  | 'sandbox:error';

/**
 * The prefix of the runner's durable agent events (`agent:tool_output`,
 * `agent:tool_call`, `agent:context_usage`, …). The server keeps them in the
 * same `thread_events` table, for replay and audit, but they are not timeline
 * events: the messages and tool calls already hold what they say, and no
 * browser reads them. A long thread had thousands of them, most of its events.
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

/** Persisted payload of a `turn_outcome` thread event: how one user turn's run ended. */
export interface TurnOutcomeEventData {
  userMessageId: string;
  status: 'completed' | 'failed' | 'stopped';
  completedAt: string;
}

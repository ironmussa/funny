import type { AgentModel } from '../models.js';
import type {
  AgentProvider,
  PermissionMode,
  ThreadMode,
  ThreadRuntime,
  ThreadSource,
  ThreadStage,
  ThreadStatus,
} from '../primitives.js';
import type { ToolPolicyId } from '../tool-policy.js';
import type { ThreadResolvedAgentProfileSnapshot } from './agent-execution-profiles.js';

export interface Thread {
  id: string;
  /**
   * Empty string `''` for scratch threads (no project). The DB column is
   * nullable; the runtime maps null → '' at the boundary. See design D1.
   */
  projectId: string;
  /**
   * True when this is a lightweight projectless thread.
   * Optional at the type level so existing thread factories/fixtures don't
   * all need updating, but the DB column is NOT NULL with default 0 — the
   * value is always present at runtime. Use `canDoGitOps(thread)` instead
   * of reading this directly. See scratch-threads/design.md (D1).
   */
  isScratch?: boolean;
  userId: string;
  title: string;
  mode: ThreadMode;
  status: ThreadStatus;
  stage: ThreadStage;
  provider: AgentProvider;
  permissionMode: PermissionMode;
  model: AgentModel;
  branch?: string;
  baseBranch?: string;
  worktreePath?: string;
  sessionId?: string;
  initialPrompt?: string;
  cost: number;
  archived?: boolean;
  pinned?: boolean;
  automationId?: string;
  source: ThreadSource;
  externalRequestId?: string;
  parentThreadId?: string;
  /** The thread's tool policy when it is not the Default one (openspec `agent-tool-policy`). */
  toolPolicy?: ToolPolicyId;
  /**
   * The thread's agent only reads: it can never change files, and the thread
   * keeps that for life (automations, the factory's reviewer and triage). Read
   * it with `isReadOnlyThread` of the client's `thread-variant.ts`.
   */
  readOnly?: boolean;
  designId?: string;
  runtime: ThreadRuntime;
  containerUrl?: string;
  containerName?: string;
  commentCount?: number;
  /** Why context recovery is needed (e.g. model/provider changed mid-thread) */
  contextRecoveryReason?: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  /** Creator/agent that generated this thread (user ID, 'external', 'pipeline', 'automation', etc.) */
  createdBy?: string;
  /** Snippet of the last assistant message (populated in list queries) */
  lastAssistantMessage?: string;
  /** Execution profile snapshot used when this thread was last started. */
  agentProfile?: ThreadResolvedAgentProfileSnapshot | null;
  agentProfileId?: string | null;
  agentProfileName?: string | null;
  agentProfileProvider?: AgentProvider | null;
  /**
   * Whether the thread can restore file checkpoints. Claude uses its native
   * SDK checkpoints; Codex uses local Git checkpoints captured before turns.
   */
  fileCheckpointingEnabled?: boolean;
  /**
   * The owner lets messages from their other threads reach this thread's agent
   * without holding them (thread-to-thread-messages). Off unless turned on.
   */
  acceptsThreadMessages?: boolean;
  /**
   * The VIEWER's own share level on this thread, populated only by the
   * single-thread fetch (`GET /threads/:id`). `null`/undefined when the viewer
   * is the owner (not a sharee). `'steer'` unlocks follow-ups + git read for a
   * non-owner. See `thread-sharing-steer`. Use the `canSteerShare` /
   * `canViewGitShare` predicates in `thread-variant.ts`, not this field directly.
   */
  viewerShareLevel?: 'view' | 'comment' | 'steer' | null;
}

export interface PaginatedThreadsResponse {
  threads: Thread[];
  total: number;
  hasMore: boolean;
}

/** `threads.projectLists`: the first page of each asked project's list. */
export interface ProjectThreadListsResponse {
  lists: Array<PaginatedThreadsResponse & { projectId: string }>;
}

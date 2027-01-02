// WebSocket event payloads and the `WSEvent` union (re-exported from `../types.js`).
import type { AutomationRunFailure } from '../contracts/automations.js';
import type { JsonObject } from '../json.js';
import type {
  AgentProvider,
  PermissionMode,
  ThreadStage,
  ThreadStatus,
  WaitingReason,
} from '../primitives.js';
import type { TeamRole } from './auth.js';
import type {
  WSActivityProgressData,
  WSActivityRemovedData,
  WSActivityUpdatedData,
  WSJobData,
  WSWatcherData,
} from './background.js';
import type {
  WSBrowserSessionOpenData,
  WSBrowserSessionNavigateData,
  WSBrowserSessionNavData,
  WSBrowserSessionInputData,
  WSBrowserSessionInspectAtData,
  WSBrowserSessionInspectRectData,
  WSBrowserSessionScreenshotData,
  WSBrowserSessionExecuteData,
  WSBrowserSessionHeartbeatData,
  WSBrowserSessionCloseData,
  WSBrowserSessionReadyData,
  WSBrowserSessionFrameData,
  WSBrowserSessionResultData,
  WSBrowserSessionConsoleData,
  WSBrowserSessionErrorData,
  WSBrowserSessionClosedData,
  WSBrowserSessionAgentOpenedData,
  WSBrowserSessionViewportData,
  WSBrowserSessionControllerData,
  WSBrowserSessionDialogData,
  WSBrowserSessionPointerData,
  WSBrowserSessionAgentActionData,
  WSBrowserSessionNavigatedData,
  WSBrowserSessionAudioData,
  WSBrowserSessionDownloadData,
} from './browser-session.js';
import type { WSGitStatusData, WSGitRefsUpdatedData, WSGitWorkflowProgressData } from './git.js';
import type { ImageAttachment } from './messages.js';
import type {
  PendingPermissionRequest,
  PermissionApprovalCapability,
} from './permission-approvals.js';
import type {
  WSPipelineRunStartedData,
  WSPipelineStageUpdateData,
  WSPipelineRunCompletedData,
  WSPipelineApprovalRequestedData,
  WSPipelineApprovalResolvedData,
} from './pipelines.js';
import type {
  WSTestActionData,
  WSTestFrameData,
  WSTestOutputData,
  WSTestStatusData,
  WSTestConsoleData,
  WSTestNetworkData,
  WSTestErrorData,
} from './test.js';
import type { ThreadEvent } from './thread-events.js';
import type { WorkflowNodeRunState, WorkflowRunChanged } from './workflows.js';

// ─── WebSocket Events ────────────────────────────────────

export interface WSInitData {
  tools: string[];
  cwd: string;
  model: string;
  // Slash commands the SDK reports for this session (names without leading
  // slash), e.g. ['compact', 'clear', 'context', ...]. Drives the client's
  // slash-command autocomplete and the send-boundary guard.
  slashCommands?: string[];
}

export interface WSMessageData {
  messageId?: string;
  role: string;
  content: string;
  author?: string;
}

export interface WSToolCallData {
  toolCallId?: string;
  messageId?: string;
  name: string;
  input: unknown;
  author?: string;
  parentToolCallId?: string;
}

export interface WSToolOutputData {
  toolCallId: string;
  output: string;
}

/** A `funny_run_checks` run started: where its progress file is. */
export interface WSCheckRunData {
  runId: string;
  kind: string;
  /** Absolute path of the test-progress / task-progress file. */
  path: string;
  /** `checkInputKey` of the tool call's input. */
  inputKey: string;
  startedAt: number;
}

export interface WSStatusData {
  status: ThreadStatus;
  waitingReason?: WaitingReason;
  permissionRequest?: { toolName: string; toolInput?: string };
  /** Provider-native request; unlike permissionRequest this is directly actionable. */
  pendingPermissionRequest?: PendingPermissionRequest;
  permissionApprovalCapability?: PermissionApprovalCapability;
  /** The live process disappeared while it owned a structured request. */
  permissionRecoveryReason?: import('./permission-approvals.js').PermissionRecoveryReason;
  permissionMode?: PermissionMode;
}

/** The account usage limit that ended a turn (`WSResultData.accountLimit`). */
export interface WSAccountLimit {
  resetsAt?: string;
  window?: string;
}

export interface WSResultData {
  status?: ThreadStatus;
  waitingReason?: WaitingReason;
  permissionRequest?: { toolName: string; toolInput?: string };
  pendingPermissionRequest?: PendingPermissionRequest;
  permissionApprovalCapability?: PermissionApprovalCapability;
  cost?: number;
  duration?: number;
  result?: string;
  stage?: ThreadStage;
  errorReason?: string;
  /**
   * With `errorReason: 'account_limit'`: the provider account's usage limit
   * ended the turn (openspec `factory-account-limit-pause`). `resetsAt` (ISO
   * 8601) and `window` (the provider's limit type, e.g. `five_hour`) come
   * from the provider's rejected rate-limit notice, absent when it sent none.
   */
  accountLimit?: WSAccountLimit;
  /**
   * funny starts the agent again on its own after this turn: a queued
   * follow-up is next. The run is not over, so the client and Web Push do not
   * announce this result as finished. A runner from before
   * `thread-running-while-command-holds` also sets it, with `status: 'completed'`,
   * while a background command of the thread is still running.
   */
  continuesAutomatically?: boolean;
  /**
   * The turn ended while a command of the thread (`funny_run_command`, not a
   * service) is still running: the run is not over and `status` is `running`.
   * The client closes the streamed turn and announces nothing (openspec
   * `thread-running-while-command-holds`).
   */
  held?: boolean;
}

export interface WSErrorData {
  error: string;
}

/**
 * Where an agent start is, before the agent's first answer: the runner
 * prepares the thread (`preparing`) and loads its tools (`tooling`), the
 * provider process starts (`launching`) and runs its start hooks (`hooks`),
 * then the model has the request (`requesting`).
 */
export type AgentStartupPhase = 'preparing' | 'tooling' | 'launching' | 'hooks' | 'requesting';

export interface WSStartupData {
  phase: AgentStartupPhase;
  /** With `hooks`: the hook event running (e.g. `SessionStart`). */
  hookEvent?: string;
  hooksDone?: number;
  hooksTotal?: number;
  /** With `hooks`: how long the oldest hook still running had run when sent, in ms. */
  hookWaitMs?: number;
}

/**
 * What the agent is producing right now, between its complete messages
 * (`agent:activity`): the model is thinking, writing text or generating a
 * tool's input (a `Write` carries the whole file, which can take many seconds
 * before the tool call shows), or the provider retries a failed API request.
 * Ephemeral: sent at most about once a second per block, never stored, and
 * cleared by the agent's next message, tool call, result or error.
 */
export type AgentActivityPhase = 'thinking' | 'text' | 'tool_input' | 'retrying';

export interface WSAgentActivityData {
  phase: AgentActivityPhase;
  /** With `tool_input`: the tool whose input the model is generating. */
  toolName?: string;
  /** With `thinking` / `text` / `tool_input`: characters generated so far in this block. */
  chars?: number;
  /** With `retrying`: the attempt that failed and the provider's retry budget. */
  attempt?: number;
  maxRetries?: number;
  /** With `retrying`: how long the provider waits before the next attempt, in ms. */
  retryDelayMs?: number;
  /** With `retrying`: the HTTP status of the failure (absent for a connection error or timeout). */
  errorStatus?: number;
}

export interface WSCompactBoundaryData {
  trigger: 'manual' | 'auto';
  preTokens: number;
  /** Context size AFTER compaction (0 when the SDK doesn't report it). */
  postTokens?: number;
  timestamp: string;
}

/** Row classification of a {@link ContextBreakdown} category (mirrors the Claude Agent SDK). */
export type ContextBreakdownKind = 'used' | 'free' | 'buffer' | 'deferred';

/**
 * Per-category context window breakdown — the data behind Claude Code's
 * `/context` report. Only the Claude SDK provider reports it; it is a
 * snapshot taken at the end of each turn.
 */
export interface ContextBreakdown {
  model: string;
  totalTokens: number;
  maxTokens: number;
  percentage: number;
  categories: {
    /** Stable row id (e.g. `messages`, `mcp_tools`); absent on older CLIs. */
    id?: string;
    name: string;
    tokens: number;
    kind: ContextBreakdownKind;
  }[];
  /** MCP tool tokens aggregated per server. */
  mcpServers: { name: string; tools: number; tokens: number }[];
  memoryFiles: { path: string; type: string; tokens: number }[];
  /**
   * Each MCP tool, largest first, by its name without the `mcp__<server>__`
   * prefix. `deferred` ones are outside the window until tool search loads them.
   * Absent from snapshots taken before it was kept.
   */
  mcpTools?: { name: string; server: string; tokens: number; deferred: boolean }[];
  /** Skills whose frontmatter is in the window, largest first; `source` is the plugin or scope. */
  skills?: { name: string; source: string; tokens: number }[];
  /** Custom agents (sub-agent types) in the window, largest first. */
  agents?: { name: string; source: string; tokens: number }[];
  /** Built-in tools outside the window until tool search loads them, largest first. */
  deferredSystemTools?: { name: string; tokens: number }[];
  /** ISO timestamp of when the snapshot was taken. */
  capturedAt: string;
}

export interface WSContextUsageData {
  inputTokens: number;
  outputTokens: number;
  cumulativeInputTokens: number;
  /** Provider whose run produced this usage snapshot (scopes window + breakdown). */
  provider?: AgentProvider;
  /** Model selected for the run that produced this usage snapshot. */
  model?: string;
  /** Live context window reported by the provider (e.g. ACP `usage_update.size`). */
  maxTokens?: number;
  /** Present on the end-of-turn snapshot from providers that report it (Claude SDK). */
  breakdown?: ContextBreakdown;
}

export interface WSCommandOutputData {
  commandId: string;
  data: string;
}

export interface WSCommandStatusData {
  commandId: string;
  projectId: string;
  label: string;
  status: 'running' | 'exited' | 'stopped';
  exitCode?: number;
}

export interface WSAutomationRunStartedData {
  automationId: string;
  runId: string;
  /** The run executes its check: it has no thread yet (the event's `threadId` is empty). */
  checking?: boolean;
}

export interface WSAutomationRunCompletedData {
  automationId: string;
  runId: string;
  /** The run's end. A completed run without findings started no agent. */
  status: 'completed' | 'failed';
  hasFindings: boolean;
  summary?: string;
  /** Why it failed. */
  failure?: AutomationRunFailure;
}

export interface WSPtyDataData {
  ptyId: string;
  /**
   * Terminal output bytes. The hot path (PTY → coalescer → WS) sends raw
   * UTF-8 bytes as Uint8Array so Socket.IO uses a binary frame instead of
   * JSON-escaping the string — this is the largest performance win for
   * heavy stdout (npm install, cat, yes). String form is still accepted
   * for restore/capture/adopt paths that don't go through the coalescer.
   */
  data: string | Uint8Array;
}

export interface WSPtyExitData {
  ptyId: string;
  exitCode: number;
}

export interface WSPtyErrorData {
  ptyId: string;
  error: string;
}

export interface WSPtyEnvActivatedData {
  ptyId: string;
  activations: Array<{ kind: 'python-venv' | 'node-version'; detail: string }>;
}

export interface WSQueueUpdateData {
  threadId: string;
  queuedCount: number;
  nextMessage?: string;
  /** Content of the message that was just dequeued and is now being processed */
  dequeuedMessage?: string;
  /** Images attached to the dequeued message */
  dequeuedImages?: ImageAttachment[];
  /** Whether the owner paused the queue; absent when the sender does not know. */
  paused?: boolean;
  /** The order changed, so a list already loaded is behind whatever the count says. */
  reordered?: boolean;
}

export interface WSWorkflowStepData {
  runId: string;
  workflowName: string;
  stepName: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  output?: JsonObject;
}

export interface WSWorkflowStatusData {
  runId: string;
  workflowName: string;
  status: 'triggered' | 'running' | 'completed' | 'failed';
  qualityScores?: Record<string, { status: string; details: string }>;
}

export interface WSThreadCreatedData {
  projectId: string;
  title: string;
  source?: string;
}

export interface WSCommentDeletedData {
  commentId: string;
}

export interface WSThreadUpdatedData {
  status?: string;
  /** The thread's generated title replaced the one cut from its prompt. */
  title?: string;
  /** Forces clients to reload durable state after a recoverable stream gap. */
  resync?: boolean;
  archived?: number;
  branch?: string | null;
  worktreePath?: string | null;
  mode?: string;
  mergedAt?: string;
  /** A follow-up switched the thread's agent provider or model. */
  provider?: string;
  model?: string;
  /** The model the server chose for the newest message sent with the automatic one (`provider` is its own). */
  routedModel?: string;
}

export interface WSThreadDeletedData {
  projectId: string;
}

export interface WSThreadStageChangedData {
  fromStage: ThreadStage | null;
  toStage: ThreadStage;
  projectId: string;
}

export interface WSRateLimitInfo {
  status: 'allowed' | 'allowed_warning' | 'rejected';
  resetsAt?: number;
  rateLimitType?: 'five_hour' | 'seven_day' | 'seven_day_opus' | 'seven_day_sonnet' | 'overage';
  utilization?: number;
  overageStatus?: 'allowed' | 'allowed_warning' | 'rejected';
  overageResetsAt?: number;
  isUsingOverage?: boolean;
  surpassedThreshold?: number;
}

export interface WSRateLimitData {
  info: WSRateLimitInfo;
}

/** The provider account a run is logged in with (Claude SDK `accountInfo()`). */
export interface AgentAccountInfo {
  email?: string;
  organization?: string;
  subscriptionType?: string;
  /** `firstParty` for an Anthropic login; Bedrock / Vertex / … otherwise. */
  apiProvider?: string;
}

/** One plan rate-limit window: `utilization` is 0-100, `resetsAt` ISO 8601. */
export interface AgentPlanUsageWindow {
  /** `five_hour`, `seven_day`, `seven_day_opus`, … or `model:<display name>`. */
  key: string;
  /** Server-supplied label (per-model windows only). */
  label?: string;
  utilization: number | null;
  resetsAt: string | null;
}

/** Claude.ai plan usage of the account (Claude SDK `/usage`). */
export interface AgentPlanUsage {
  windows: AgentPlanUsageWindow[];
  extraUsage?: {
    usedCredits: number | null;
    monthlyLimit: number | null;
    utilization: number | null;
    currency?: string | null;
  };
}

/**
 * The account a run uses, sent at session start and after every turn.
 * `provider` identifies the agent provider (`claude`, `antigravity`, …) so
 * accounts and plan limits stay scoped per provider. `profileId` /
 * `profileName` name the funny execution profile (e.g. CLAUDE_CONFIG_DIR);
 * both null for the runner's default login. `usage` is absent when plan
 * limits do not apply (API key, Bedrock, …) or the provider does not report
 * them.
 */
export interface WSAgentAccountData {
  /** Agent provider whose account / plan limits this snapshot describes. */
  provider?: AgentProvider;
  profileId: string | null;
  profileName: string | null;
  account: AgentAccountInfo;
  usage?: AgentPlanUsage;
}

export interface WSAutomationRunUpdatedData {
  automationId: string;
  runId: string;
  triageStatus?: string;
  status?: string;
}

export interface WSThreadEventData {
  event: ThreadEvent;
}

export interface WSWorktreeSetupData {
  step: string;
  label: string;
  status: 'running' | 'completed' | 'failed';
  error?: string;
}

export type WSEvent =
  | { type: 'agent:init'; threadId: string; data: WSInitData }
  | { type: 'agent:message'; threadId: string; data: WSMessageData }
  | { type: 'agent:tool_call'; threadId: string; data: WSToolCallData }
  | { type: 'agent:tool_output'; threadId: string; data: WSToolOutputData }
  | { type: 'agent:check_run'; threadId: string; data: WSCheckRunData }
  | { type: 'agent:status'; threadId: string; data: WSStatusData }
  | { type: 'agent:result'; threadId: string; data: WSResultData }
  | { type: 'agent:error'; threadId: string; data: WSErrorData }
  | { type: 'agent:startup'; threadId: string; data: WSStartupData }
  | { type: 'agent:activity'; threadId: string; data: WSAgentActivityData }
  | { type: 'agent:compact_boundary'; threadId: string; data: WSCompactBoundaryData }
  | { type: 'agent:context_usage'; threadId: string; data: WSContextUsageData }
  | { type: 'agent:rate_limit'; threadId: string; data: WSRateLimitData }
  | { type: 'agent:account'; threadId: string; data: WSAgentAccountData }
  | { type: 'command:output'; threadId: string; data: WSCommandOutputData }
  | { type: 'command:status'; threadId: string; data: WSCommandStatusData }
  | { type: 'automation:run_started'; threadId: string; data: WSAutomationRunStartedData }
  | { type: 'automation:run_completed'; threadId: string; data: WSAutomationRunCompletedData }
  | { type: 'automation:run_updated'; threadId: string; data: WSAutomationRunUpdatedData }
  | {
      type: 'pulse:updated';
      threadId: string;
      data: import('../contracts/pulse.js').PulseCounts;
    }
  | { type: 'watcher:created'; threadId: string; data: WSWatcherData }
  | { type: 'watcher:fired'; threadId: string; data: WSWatcherData }
  | { type: 'watcher:rescheduled'; threadId: string; data: WSWatcherData }
  | { type: 'watcher:completed'; threadId: string; data: WSWatcherData }
  | { type: 'watcher:cancelled'; threadId: string; data: WSWatcherData }
  | { type: 'job:created'; threadId: string; data: WSJobData }
  | { type: 'job:exited'; threadId: string; data: WSJobData }
  | { type: 'job:killed'; threadId: string; data: WSJobData }
  | { type: 'job:cancelled'; threadId: string; data: WSJobData }
  /** A running job changed without ending (a command became a service). */
  | { type: 'job:updated'; threadId: string; data: WSJobData }
  | { type: 'git:status'; threadId: string; data: WSGitStatusData }
  | { type: 'git:refs-updated'; threadId: string; data: WSGitRefsUpdatedData }
  | { type: 'pty:data'; threadId: string; data: WSPtyDataData }
  | { type: 'pty:exit'; threadId: string; data: WSPtyExitData }
  | { type: 'pty:error'; threadId: string; data: WSPtyErrorData }
  | { type: 'pty:env_activated'; threadId: string; data: WSPtyEnvActivatedData }
  | { type: 'thread:created'; threadId: string; data: WSThreadCreatedData }
  | { type: 'thread:deleted'; threadId: string; data: WSThreadDeletedData }
  | { type: 'thread:stage-changed'; threadId: string; data: WSThreadStageChangedData }
  | { type: 'thread:comment_deleted'; threadId: string; data: WSCommentDeletedData }
  | { type: 'thread:updated'; threadId: string; data: WSThreadUpdatedData }
  | { type: 'thread:queue_update'; threadId: string; data: WSQueueUpdateData }
  | { type: 'workflow:step'; threadId: string; data: WSWorkflowStepData }
  | { type: 'workflow:status'; threadId: string; data: WSWorkflowStatusData }
  | { type: 'workflow:node_state'; threadId: string; data: WorkflowNodeRunState }
  | { type: 'workflow:run_changed'; threadId: string; data: WorkflowRunChanged }
  | { type: 'thread:event'; threadId: string; data: WSThreadEventData }
  | { type: 'git:workflow_progress'; threadId: string; data: WSGitWorkflowProgressData }
  | { type: 'worktree:setup'; threadId: string; data: WSWorktreeSetupData }
  | { type: 'worktree:setup_complete'; threadId: string; data: WSWorktreeSetupCompleteData }
  | { type: 'clone:progress'; threadId: string; data: WSCloneProgressData }
  | { type: 'desktop-session:action'; threadId: ''; data: WSDesktopActionData }
  | { type: 'desktop-session:frame'; threadId: ''; data: WSDesktopFrameData }
  | { type: 'desktop-session:stream'; threadId: ''; data: WSDesktopStreamFrameData }
  | { type: 'desktop-session:stream-state'; threadId: ''; data: WSDesktopStreamStateData }
  | { type: 'device-session:stream'; threadId: ''; data: WSDeviceStreamFrameData }
  | { type: 'device-session:stream-state'; threadId: ''; data: WSDeviceStreamStateData }
  /** Who uses or waits for the runner's Android devices changed: read `/api/device/status` again. */
  | { type: 'device-session:leases'; threadId: ''; data: Record<string, never> }
  | { type: 'activity:updated'; threadId: ''; data: WSActivityUpdatedData }
  | { type: 'activity:removed'; threadId: ''; data: WSActivityRemovedData }
  | { type: 'activity:progress'; threadId: ''; data: WSActivityProgressData }
  | { type: 'pipeline:run_started'; threadId: string; data: WSPipelineRunStartedData }
  | { type: 'pipeline:stage_update'; threadId: string; data: WSPipelineStageUpdateData }
  | { type: 'pipeline:run_completed'; threadId: string; data: WSPipelineRunCompletedData }
  | {
      type: 'pipeline:approval_requested';
      threadId: string;
      data: WSPipelineApprovalRequestedData;
    }
  | {
      type: 'pipeline:approval_resolved';
      threadId: string;
      data: WSPipelineApprovalResolvedData;
    }
  | { type: 'org:member_added'; threadId: ''; data: WSOrgMemberData }
  | { type: 'org:member_removed'; threadId: ''; data: WSOrgMemberData }
  | { type: 'org:invitation_received'; threadId: ''; data: WSOrgInvitationData }
  | { type: 'test:frame'; threadId: string; data: WSTestFrameData }
  | { type: 'test:output'; threadId: string; data: WSTestOutputData }
  | { type: 'test:status'; threadId: string; data: WSTestStatusData }
  | { type: 'test:console'; threadId: string; data: WSTestConsoleData }
  | { type: 'test:network'; threadId: string; data: WSTestNetworkData }
  | { type: 'test:error'; threadId: string; data: WSTestErrorData }
  | { type: 'test:action'; threadId: string; data: WSTestActionData }
  // ─── Browser annotator panel (CDP-driven Chromium sessions) ─────────────
  | { type: 'browser-session:open'; threadId: ''; data: WSBrowserSessionOpenData }
  | { type: 'browser-session:navigate'; threadId: ''; data: WSBrowserSessionNavigateData }
  | { type: 'browser-session:nav'; threadId: ''; data: WSBrowserSessionNavData }
  | { type: 'browser-session:input'; threadId: ''; data: WSBrowserSessionInputData }
  | { type: 'browser-session:inspect-at'; threadId: ''; data: WSBrowserSessionInspectAtData }
  | { type: 'browser-session:inspect-rect'; threadId: ''; data: WSBrowserSessionInspectRectData }
  | { type: 'browser-session:screenshot'; threadId: ''; data: WSBrowserSessionScreenshotData }
  | { type: 'browser-session:execute'; threadId: ''; data: WSBrowserSessionExecuteData }
  | { type: 'browser-session:heartbeat'; threadId: ''; data: WSBrowserSessionHeartbeatData }
  | { type: 'browser-session:close'; threadId: ''; data: WSBrowserSessionCloseData }
  | { type: 'browser-session:ready'; threadId: ''; data: WSBrowserSessionReadyData }
  | { type: 'browser-session:frame'; threadId: ''; data: WSBrowserSessionFrameData }
  | { type: 'browser-session:result'; threadId: ''; data: WSBrowserSessionResultData }
  | { type: 'browser-session:console'; threadId: ''; data: WSBrowserSessionConsoleData }
  | { type: 'browser-session:error'; threadId: ''; data: WSBrowserSessionErrorData }
  | { type: 'browser-session:closed'; threadId: ''; data: WSBrowserSessionClosedData }
  | {
      type: 'browser-session:agent-opened';
      threadId: '';
      data: WSBrowserSessionAgentOpenedData;
    }
  | { type: 'browser-session:viewport'; threadId: ''; data: WSBrowserSessionViewportData }
  | { type: 'browser-session:controller'; threadId: ''; data: WSBrowserSessionControllerData }
  | { type: 'browser-session:dialog'; threadId: ''; data: WSBrowserSessionDialogData }
  | { type: 'browser-session:pointer'; threadId: ''; data: WSBrowserSessionPointerData }
  | {
      type: 'browser-session:agent-action';
      threadId: '';
      data: WSBrowserSessionAgentActionData;
    }
  | { type: 'browser-session:navigated'; threadId: ''; data: WSBrowserSessionNavigatedData }
  | { type: 'browser-session:audio'; threadId: ''; data: WSBrowserSessionAudioData }
  | { type: 'browser-session:download'; threadId: ''; data: WSBrowserSessionDownloadData }
  | { type: 'code_tour:updated'; threadId: string; data: WSCodeTourUpdatedData };

export interface WSCodeTourUpdatedData {
  codeTourId: string | null;
  version?: number;
  title?: string;
}

export interface WSOrgMemberData {
  organizationId: string;
  userId: string;
  role: TeamRole;
}

export interface WSOrgInvitationData {
  invitationId: string;
  organizationId: string;
  organizationName: string;
  role: TeamRole;
}

export interface WSWorktreeSetupCompleteData {
  branch: string;
  worktreePath?: string;
}

/**
 * What a thread's agent did on the user's desktop (`funny_desktop`). User-scoped
 * like browser-session events: the thread travels in `data`, and only the
 * runner owner receives it.
 */
export interface WSDesktopActionData {
  threadId: string;
  /** Monotonic per thread, so the panel can order and de-duplicate. */
  seq: number;
  /** The tool without its prefix: `snapshot`, `act`, `launch`, … */
  tool: string;
  /** One line for the user: `click button "7" · gnome-calculator`. */
  label: string;
  app?: string;
  ok: boolean;
  error?: string;
  at: number;
  /** On the thread's own sandbox, not the user's computer. */
  sandbox?: true;
}

/**
 * A capture of the user's display after an agent action, saved in the user's
 * assets directory (read through the raw-file route). `unavailable` instead of
 * `path` when the desktop gives no pixels (Wayland consent denied, no display).
 */
export interface WSDesktopFrameData {
  threadId: string;
  seq: number;
  path?: string;
  unavailable?: string;
  at: number;
}

/**
 * One frame of the live desktop stream (the runner owner's whole screen, while
 * their Desktop panel is open), base64 in `data` as the runner sends it.
 *
 * - `h264`: one Annex B access unit (constrained baseline, no B-frames). It
 *   reaches the browser inline and in order: a delta frame needs every frame
 *   since the last `key` one, so after a gap in `seq` the browser waits for
 *   the next keyframe.
 * - `jpeg` (the default when `codec` is absent): the server keeps the image as
 *   a short-lived resource and sends the browser only its `url`, which the
 *   panel fetches (a newer frame skips the ones in between).
 */
export interface WSDesktopStreamFrameData {
  /** The sandbox thread whose desktop it is; absent: the user's own computer. */
  threadId?: string;
  /** Monotonic per stream, starting at 1. */
  seq: number;
  width: number;
  height: number;
  at: number;
  codec?: 'jpeg' | 'h264';
  /** `h264` only: a keyframe, decodable without the frames before it. */
  key?: boolean;
  /**
   * Encoded frame bytes: base64 from the runner, delivered as a Socket.IO
   * binary attachment (`Uint8Array` / `ArrayBuffer`) to the browser. Oversized
   * JPEG frames fall back to `url`.
   */
  data?: string | Uint8Array | ArrayBuffer;
  /** `jpeg`, server → browser fallback for oversized frames (`/api/browser-v1/resources/<id>`). */
  url?: string;
}

/** Where the live desktop stream is: asked to start, waiting for the desktop's consent, live, or off. */
export type DesktopStreamState = 'starting' | 'consent' | 'live' | 'stopped' | 'unavailable';

/** What the live desktop stream shows: the whole screen, or one window the user picks. */
export type DesktopStreamSource = 'screen' | 'window';

export interface WSDesktopStreamStateData {
  /** The sandbox thread whose desktop it is; absent: the user's own computer. */
  threadId?: string;
  state: DesktopStreamState;
  /** Why it stopped or is unavailable, for the panel. */
  reason?: string;
  at: number;
}

/**
 * One frame of an Android device's live screen (the Device panel's video),
 * base64 in `data`: one H.264 Annex B access unit, as the device's own encoder
 * made it. It reaches the browser inline and in order, like a desktop video
 * frame: after a gap in `seq` the browser waits for the next `key` frame, and
 * asks the runner for one.
 */
export interface WSDeviceStreamFrameData {
  /** The device the frame is of (`adb` serial). */
  serial: string;
  /** Monotonic per stream, starting at 1. */
  seq: number;
  /** The video's size: the device's screen, scaled down. */
  width: number;
  height: number;
  at: number;
  /** A keyframe, decodable without the frames before it. */
  key: boolean;
  /** H.264 Annex B access unit (base64 from runner; binary attachment to browser). */
  data: string | Uint8Array | ArrayBuffer;
}

/** Where a device's live video is: frames are coming, it was stopped, or the device cannot make it. */
export type DeviceStreamState = 'live' | 'stopped' | 'unavailable';

export interface WSDeviceStreamStateData {
  serial: string;
  state: DeviceStreamState;
  /** Why it stopped or is unavailable, for the panel. */
  reason?: string;
  at: number;
}

export interface WSCloneProgressData {
  cloneId: string;
  phase: string;
  percent?: number;
  /** `done` and `failed` are the clone's last event. */
  status?: 'running' | 'done' | 'failed';
  /** The created project, on the `done` event. */
  projectId?: string;
  error?: string;
}

export type WSEventType = WSEvent['type'];

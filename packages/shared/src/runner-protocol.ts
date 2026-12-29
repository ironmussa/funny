/**
 * Runner ↔ Central Server Protocol Types
 *
 * Defines the contract between local runners and the central funny server.
 * Communication uses native gRPC for realtime events, tunnel requests, and
 * data persistence. HTTP remains only for registration and enrollment bootstrap.
 *
 * Key design: Runners are project-agnostic. They register as available machines.
 * The central server assigns projects to runners via the admin UI/API.
 * The runner receives tasks with a `cwd` and executes them — it never needs
 * to know about projects upfront.
 */

import type { JsonObject } from './json.js';
import type {
  AgentModel,
  AgentProvider,
  PendingPermissionRequest,
  PermissionMode,
} from './types.js';

// ─── Tunnel Limits ──────────────────────────────────────

/**
 * gRPC operations carry project/thread and tunnel payloads. Keep both channel
 * directions above that payload ceiling while still
 * bounding allocations at the transport boundary.
 */
export const RUNNER_GRPC_MAX_MESSAGE_BYTES = 32 * 1024 * 1024;

/**
 * WebSocket carrier for the native runner gRPC transport. Runners outside the
 * server's private network (sandboxes, laptops) reach the gRPC listener through
 * the public HTTPS origin: the same `runner.v2` HTTP/2 bytes ride inside binary
 * WebSocket frames, because HTTP edges (e.g. Railway) only speak HTTP/1.1
 * upstream. This is a carrier, not an alternative protocol.
 */
export const RUNNER_GRPC_WS_PATH = '/api/runner-grpc/ws';

/** Bytes either end of the carrier may hold for a slow peer before closing it. */
export const RUNNER_GRPC_WS_MAX_BUFFERED_BYTES = 16 * 1024 * 1024;

/**
 * Event types a runner may send as an unscoped `UserEvent` (relayed only to
 * the runner owner's browser sessions, never persisted). Both ends enforce it.
 * `clone:progress` belongs to no thread: as a thread-scoped event the server
 * refused it (no thread `clone:<id>`), so the clone view never got progress.
 * `activity:progress` is an activity's transient percentage
 * (track-background-activities); the rows themselves go through the data channel.
 * `git:refs-updated` is one when it is about a project's repository; about one
 * thread's checkout it is sent for that thread.
 */
export function isRunnerUserEventType(type: string): boolean {
  return (
    type.startsWith('browser-session:') ||
    type === 'desktop-session:action' ||
    type === 'desktop-session:frame' ||
    type === 'desktop-session:stream' ||
    type === 'desktop-session:stream-state' ||
    type === 'device-session:stream' ||
    type === 'device-session:stream-state' ||
    type === 'device-session:leases' ||
    type === 'clone:progress' ||
    type === 'activity:progress' ||
    type === 'git:refs-updated'
  );
}

/**
 * Kinds of event a runner may send for a thread (the part before `:`). The
 * others never belong to one: browser, desktop and device sessions, clones and
 * activities are user events (above), terminals have their own stream, and the
 * server makes the organization events.
 */
const RUNNER_THREAD_EVENT_KINDS = new Set([
  'agent',
  'automation',
  'code_tour',
  'command',
  'git',
  'job',
  'pipeline',
  'test',
  'thread',
  'watcher',
  'workflow',
  'worktree',
]);

/** Whether a runner may send this event type scoped to a thread. The server enforces it. */
export function isRunnerThreadEventType(type: string): boolean {
  const [kind = '', name] = type.split(':', 2);
  return Boolean(name) && RUNNER_THREAD_EVENT_KINDS.has(kind);
}

/**
 * How a tunneled response body string is encoded on the wire.
 *
 * The central proxy represents the assembled body as a string. A `utf8` body is the
 * response text verbatim (JSON API responses, HTML, SVG…). A `base64` body is a
 * base64 encoding of the raw bytes — used for binary responses (images, video,
 * PDFs, octet-stream) that `response.text()` would corrupt by decoding as UTF-8.
 * Absent ⇒ `utf8` for back-compat with older runners.
 */
export type TunnelBodyEncoding = 'utf8' | 'base64';

/** A tunneled HTTP response assembled from the gRPC response stream. */
export interface TunnelHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string | null;
  /** Encoding of `body`. Absent ⇒ `utf8` (back-compat). */
  bodyEncoding?: TunnelBodyEncoding;
}

/**
 * True when a response with this `content-type` is safe to carry as a UTF-8
 * string through the tunnel. Everything else (images, video, audio, PDF,
 * octet-stream, fonts…) must be base64-encoded so the bytes survive intact.
 *
 * Textual = `text/*`, JSON (`application/json`, `*+json`, ndjson), XML/SVG
 * (`application/xml`, `*+xml`, `image/svg+xml`), JS/ECMAScript, and YAML. A
 * missing content-type is treated as textual to preserve the legacy behavior
 * (every pre-existing tunneled response is a JSON API payload).
 */
export function isTextualContentType(contentType: string | undefined | null): boolean {
  if (!contentType) return true;
  const ct = contentType.toLowerCase();
  if (ct.startsWith('text/')) return true;
  if (ct.startsWith('image/svg+xml')) return true;
  if (/^application\/(json|ld\+json|x-ndjson|xml|javascript|ecmascript|yaml|x-yaml)\b/.test(ct)) {
    return true;
  }
  return /\+(json|xml)\b/.test(ct);
}

// ─── Runner Identity ────────────────────────────────────

export type RunnerStatus = 'online' | 'busy' | 'offline';

/** GET/PUT /api/projects/:id/runner-settings (project-runner-binding). */
export interface ProjectRunnerSettingsResponse {
  projectId: string;
  /** The runner that serves the project; null when its owner must choose one. */
  dedicatedRunnerId: string | null;
  /** Whether the project has its own GitHub token (the value is never returned). */
  hasGithubToken: boolean;
  /** The owner's default runner: projectless work, and the one a new project gets. */
  generalRunnerId?: string | null;
  /** The owner's machines, sandboxes left out. */
  runners?: RunnerInfo[];
}

export interface UpdateProjectRunnerSettingsRequest {
  dedicatedRunnerId?: string;
  /** Plaintext token to store encrypted; null clears it; omitted keeps it. */
  githubToken?: string | null;
}

export interface RunnerInfo {
  runnerId: string;
  name: string;
  hostname: string;
  os: string;
  /** Optional base directory where repos live (for admin reference) */
  workspace?: string;
  /** Browser-reachable public base URL for direct media streaming (transport C).
   *  When set, the server hands browsers a signed URL to `<this>/api/files/raw-signed`
   *  so media bytes stream straight from the runner instead of through the central proxy.
   *  Absent ⇒ media falls back to the proxied `/api/files/raw` gRPC tunnel. */
  publicMediaUrl?: string;
  status: RunnerStatus;
  /** 'general' serves projectless + non-pinned projects; 'dedicated' only its projects. */
  role?: 'general' | 'dedicated';
  activeThreadCount: number;
  /** Project IDs assigned to this runner by the admin */
  assignedProjectIds: string[];
  registeredAt: string;
  lastHeartbeatAt: string;
}

// ─── Provider advertisement (runner-installed providers) ────

/** A model entry advertised for a static-catalog external provider. */
export interface AdvertisedModelEntry {
  id: string;
  label: string;
  contextWindow: number;
  i18nKey: string;
}

/**
 * The PUBLIC FACE of a runner-installed (external) provider — the subset the
 * server/client need for the picker, validation, and settings. The spawn
 * command and quirks stay on the runner (provider-manifest-loader, runner-owned
 * model): the server never receives them.
 */
export interface AdvertisedProvider {
  id: string;
  label: string;
  models: {
    kind: 'static' | 'dynamic';
    defaultModel: string;
    /** Present for static-catalog providers; dynamic ones discover at runtime. */
    entries?: AdvertisedModelEntry[];
  };
  attachmentLimits: { inlineMaxBytes: number; uploadMaxBytes: number; hardMaxBytes: number };
  auth: { mode: 'runner-preauth' | 'provider-key'; providerKeyId?: string };
}

// ─── HTTP: Registration ─────────────────────────────────

export interface RunnerRegisterRequest {
  /** Friendly name for this runner (e.g. "Argenis MacBook") */
  name: string;
  /** Machine hostname */
  hostname: string;
  /** Operating system (e.g. "linux", "darwin", "win32") */
  os: string;
  /** Optional base workspace directory where repos live */
  workspace?: string;
  /** Browser-reachable public base URL for direct media streaming (transport C).
   *  From `RUNNER_PUBLIC_MEDIA_URL`. Optional — absent disables direct media. */
  publicMediaUrl?: string;
  /** External providers installed on this runner (public face only). */
  providers?: AdvertisedProvider[];
  /** Built-in ACP providers currently ACTIVE on this runner (lean-core: the set
   *  may be trimmed via FUNNY_PROVIDERS). The client hides inactive built-ins
   *  from the picker. Absent = unknown (don't filter — no regression). */
  activeBuiltins?: string[];
  /** Active providers that can actually RUN on this runner (CLI resolvable),
   *  including claude. The client greys out active-but-unavailable providers in
   *  the picker. Absent = unknown (don't gate — no regression). */
  availableProviders?: string[];
  /** Claude models this runner's Claude Code is too old for, with the version
   *  each needs (claude-cli-from-host). The client leaves them out of the picker.
   *  Absent = unknown (don't filter). */
  unavailableModels?: UnavailableModel[];
}

export interface RunnerRegisterResponse {
  runnerId: string;
  /** Token for authenticating subsequent requests */
  token: string;
  /**
   * The user that owns this runner. The runner only accepts direct-HTTP
   * session-cookie auth from this user (security H7). Optional for
   * compatibility with older servers; absent ⇒ cookie auth stays disabled.
   */
  ownerUserId?: string;
  /**
   * This runner's OWN forwarding key (`deriveRunnerForwardingKey`) — never the
   * deployment-wide `RUNNER_AUTH_SECRET`. Lets an invite-token runner verify
   * proxied requests without holding the root secret.
   */
  forwardingKey?: string;
}

// ─── HTTP: Device-Link Enrollment ───────────────────────
// Zero-config runner enrollment, shaped like the OAuth 2.0 Device
// Authorization Grant. A runner with no credentials starts an enrollment,
// shows a short `userCode` to the operator, and polls until a logged-in user
// approves it — at which point the runner receives its credentials (bearer +
// its own per-runner forwarding key) and never needs a hand-carried token or secret.

/** Runner → Server (public): begin a device-link enrollment. */
export interface EnrollStartRequest {
  /** Machine hostname (shown to the approver). */
  hostname: string;
  /** Operating system (e.g. "linux", "darwin", "win32"). */
  os: string;
}

/** Server → Runner: the short human code + the long machine poll token. */
export interface EnrollStartResponse {
  /** Short, human-readable code the operator enters in the funny UI. */
  userCode: string;
  /** Long, high-entropy token the runner keeps and polls with. Never shown to a human. */
  pollToken: string;
  /** Seconds until this enrollment expires if not approved. */
  expiresIn: number;
  /** Suggested seconds between poll attempts. */
  interval: number;
}

/** Runner → Server (public): poll for approval, keyed by the poll token. */
export interface EnrollPollRequest {
  pollToken: string;
}

/**
 * Server → Runner: enrollment poll result. `pending` until a user approves;
 * `approved` carries the credentials exactly once (then the enrollment is
 * consumed). Mirrors the fields a runner needs to connect: the bearer token
 * and the runner's own forwarding key.
 */
export type EnrollPollResponse =
  | { status: 'pending' }
  | {
      status: 'approved';
      runnerId: string;
      /** Bearer token for authenticating subsequent runner requests. */
      token: string;
      /**
       * This runner's OWN forwarding key (`deriveRunnerForwardingKey`), used to
       * verify forwarded identity / `X-Runner-Auth` / signed media URLs. It is
       * NOT the deployment-wide `RUNNER_AUTH_SECRET` (security H1): it is only
       * valid for this runner and never authenticates to the server.
       */
      forwardingKey: string;
      /** The approving user — the runner's owner (security H7). */
      ownerUserId: string;
    };

/**
 * Server → Client: metadata about a pending enrollment, shown in the approval
 * confirm dialog so the user can verify it is their runner before approving.
 */
export interface EnrollmentInfo {
  userCode: string;
  hostname: string;
  os: string;
  /** Originating IP of the runner's start request. */
  ip: string;
  createdAt: string;
}

/** Client → Server (authenticated): approve a pending enrollment by user code. */
export interface EnrollApproveRequest {
  userCode: string;
}

// ─── HTTP: Heartbeat ────────────────────────────────────

/** A model a runner does not offer, and the Claude Code version that would run it. */
export interface UnavailableModel {
  model: string;
  needs: string;
}

export interface RunnerHeartbeatRequest {
  activeThreadIds: string[];
  /** External providers installed on this runner (public face only). Kept on
   *  the heartbeat so the server's per-runner provider set stays fresh as the
   *  operator adds/removes extensions. */
  providers?: AdvertisedProvider[];
  /** Built-in ACP providers currently active on this runner (lean-core). */
  activeBuiltins?: string[];
  /** Active providers that can actually run on this runner (model-picker-availability). */
  availableProviders?: string[];
  /** Claude models this runner's Claude Code is too old for, with the version
   *  each needs (claude-cli-from-host). The client leaves them out of the picker.
   *  Absent = unknown (don't filter). */
  unavailableModels?: UnavailableModel[];
}

export interface RunnerHeartbeatResponse {
  ok: boolean;
}

// ─── HTTP: Task Polling ─────────────────────────────────

export type RunnerTaskType = 'start_agent' | 'stop_agent' | 'send_message' | 'git_operation';

export interface RunnerTask {
  taskId: string;
  type: RunnerTaskType;
  threadId: string;
  payload: RunnerTaskPayload;
  createdAt: string;
}

export type RunnerTaskPayload =
  | StartAgentPayload
  | StopAgentPayload
  | SendMessagePayload
  | GitOperationPayload;

// ── Start Agent ──

export interface StartAgentPayload {
  type: 'start_agent';
  prompt: string;
  /** The working directory where the agent should run (resolved by the central server) */
  cwd: string;
  model: AgentModel;
  provider: AgentProvider;
  permissionMode: PermissionMode;
  images?: unknown[];
  allowedTools?: string[];
  disallowedTools?: string[];
  sessionId?: string;
  systemPrefix?: string;
}

// ── Stop Agent ──

export interface StopAgentPayload {
  type: 'stop_agent';
}

// ── Send Follow-up Message ──

export interface SendMessagePayload {
  type: 'send_message';
  content: string;
  model?: AgentModel;
  permissionMode?: PermissionMode;
  images?: unknown[];
}

// ── Git Operations ──

export type GitOperationType =
  | 'diff'
  | 'diff_summary'
  | 'single_file_diff'
  | 'stage'
  | 'unstage'
  | 'revert'
  | 'commit'
  | 'push'
  | 'create_pr'
  | 'merge'
  | 'branches'
  | 'current_branch'
  | 'default_branch'
  | 'log'
  | 'status_summary'
  | 'pull'
  | 'stash'
  | 'stash_pop'
  | 'stash_list'
  | 'reset_soft'
  | 'create_worktree'
  | 'list_worktrees'
  | 'remove_worktree';

export interface GitOperationPayload {
  type: 'git_operation';
  operation: GitOperationType;
  cwd: string;
  /** The `GitCommand.parameters` protobuf Struct: plain JSON. */
  params: JsonObject;
}

// ─── HTTP: Task Result ──────────────────────────────────

export interface RunnerTaskResultRequest {
  taskId: string;
  success: boolean;
  data?: unknown;
  error?: string;
}

// ─── HTTP: Git Operation (Direct) ───────────────────────
// These allow the central server to proxy git requests to the runner

export interface RunnerGitRequest {
  operation: GitOperationType;
  cwd: string;
  /** The `GitCommand.parameters` protobuf Struct: plain JSON. */
  params: JsonObject;
}

export interface RunnerGitResponse {
  success: boolean;
  data?: unknown;
  error?: string;
}

// ─── HTTP: Project Assignment ───────────────────────────
// Admin assigns projects to runners from the central server UI.
// The runner never needs to know project IDs — it just executes
// tasks at the cwd the server provides.

export interface RunnerProjectAssignment {
  runnerId: string;
  projectId: string;
  /** The local path on the runner machine where this project lives */
  localPath: string;
  assignedAt: string;
}

export interface AssignProjectRequest {
  projectId: string;
  /** The local path on the runner machine where this project repo lives */
  localPath: string;
}

export interface UnassignProjectRequest {
  projectId: string;
}

// ─── Pending Tasks Response ─────────────────────────────

export interface PendingTasksResponse {
  tasks: RunnerTask[];
}

// ─── Data Persistence Protocol ──────────────────────────
// Runner → Server: stream data for persistence
// Instead of persisting locally, the runner sends data to the server

export type RunnerDataMessage =
  | DataInsertMessage
  | DataInsertToolCall
  | DataUpdateThread
  | DataUpdateMessage
  | DataUpdateToolCallOutput
  | DataSaveThreadEvent
  | DataCreatePendingPermissionRequest
  | DataResolvePendingPermissionRequest
  | DataExpirePendingPermissionRequest
  | DataInsertComment
  | DataDeleteMessagesAfter;

/** Runner → Server: persist a new message */
export interface DataInsertMessage {
  type: 'data:insert_message';
  requestId: string;
  payload: {
    threadId: string;
    role: string;
    content: string;
    images?: string | null;
    model?: string | null;
    permissionMode?: string | null;
    effort?: string | null;
    author?: string | null;
    timestamp?: string | null;
  };
}

/** Runner → Server: persist a new tool call */
export interface DataInsertToolCall {
  type: 'data:insert_tool_call';
  requestId: string;
  payload: {
    messageId: string;
    name: string;
    input: string;
    author?: string | null;
    parentToolCallId?: string | null;
  };
}

/** Runner → Server: update thread fields */
export interface DataUpdateThread {
  type: 'data:update_thread';
  payload: {
    threadId: string;
    /**
     * Column changes, carried as the `UpdateThread.updates` protobuf Struct.
     * The server parses them as a JSON object and drops the immutable columns.
     */
    updates: JsonObject;
  };
}

/** Runner → Server: update message content */
export interface DataUpdateMessage {
  type: 'data:update_message';
  payload: {
    messageId: string;
    content: string;
  };
}

/** Runner → Server: update tool call output */
export interface DataUpdateToolCallOutput {
  type: 'data:update_tool_call_output';
  payload: {
    toolCallId: string;
    output: string;
  };
}

/** Runner → Server: save thread event */
export interface DataSaveThreadEvent {
  type: 'data:save_thread_event';
  payload: {
    threadId: string;
    eventType: string;
    /** The `SaveThreadEvent.data` protobuf Struct, stored as the event's JSON. */
    data: JsonObject;
  };
}

/** Runner → Server: persist sanitized metadata for a live ACP permission request. */
export interface DataCreatePendingPermissionRequest {
  type: 'data:create_pending_permission_request';
  requestId: string;
  payload: PendingPermissionRequest;
}

export interface DataResolvePendingPermissionRequest {
  type: 'data:resolve_pending_permission_request';
  requestId: string;
  payload: { requestId: string; decision: import('./types.js').PermissionDecision };
}

export interface DataExpirePendingPermissionRequest {
  type: 'data:expire_pending_permission_request';
  requestId: string;
  payload: { requestId: string };
}

/** Runner → Server: delete every message after the anchor in a thread */
export interface DataDeleteMessagesAfter {
  type: 'data:delete_messages_after';
  requestId: string;
  payload: {
    threadId: string;
    anchorMessageId: string;
  };
}

/** Server → Runner: response with deleted row count */
export interface DataDeleteMessagesAfterResponse {
  type: 'data:delete_messages_after_response';
  requestId: string;
  deletedCount: number;
}

/** Runner → Server: insert a comment */
export interface DataInsertComment {
  type: 'data:insert_comment';
  payload: {
    threadId: string;
    userId: string;
    source: string;
    content: string;
  };
}

// ─── Data Persistence Responses ─────────────────────────
// Server → Runner: acknowledge data operations

export type ServerDataResponse =
  | DataInsertMessageResponse
  | DataInsertToolCallResponse
  | DataDeleteMessagesAfterResponse
  | DataAck;

/** Server → Runner: response with generated ID for inserted message */
export interface DataInsertMessageResponse {
  type: 'data:insert_message_response';
  requestId: string;
  messageId: string;
}

/** Server → Runner: response with generated ID for inserted tool call */
export interface DataInsertToolCallResponse {
  type: 'data:insert_tool_call_response';
  requestId: string;
  toolCallId: string;
}

/** Server → Runner: generic acknowledgment */
export interface DataAck {
  type: 'data:ack';
  requestId: string;
  success: boolean;
  error?: string;
}

// ─── Data Query Protocol ────────────────────────────────
// Runner → Server: query data from the server
// Used when runner needs to read data it doesn't have locally

export type RunnerDataQuery =
  | DataGetThread
  | DataGetThreadByExternalRequestId
  | DataGetThreadBySessionId
  | DataGetThreadWithMessages
  | DataGetThreadMessages
  | DataGetToolCall
  | DataFindToolCall;

/** Runner → Server: get thread by ID */
export interface DataGetThread {
  type: 'data:get_thread';
  requestId: string;
  threadId: string;
}

/** Runner -> Server: get thread by external request ID */
export interface DataGetThreadByExternalRequestId {
  type: 'data:get_thread_by_external_request_id';
  requestId: string;
  externalRequestId: string;
}

/** Runner -> Server: get thread by Claude/agent session ID */
export interface DataGetThreadBySessionId {
  type: 'data:get_thread_by_session_id';
  requestId: string;
  sessionId: string;
}

/** Runner → Server: get thread with its messages + tool calls */
export interface DataGetThreadWithMessages {
  type: 'data:get_thread_with_messages';
  requestId: string;
  threadId: string;
  messageLimit?: number;
  messageProgress?: number;
  messageAnchorId?: string;
}

/** Runner → Server: get paginated messages for a thread.
 *  Mirrors `messageRepo.getThreadMessages({ threadId, cursor?, limit })`. */
export interface DataGetThreadMessages {
  type: 'data:get_thread_messages';
  requestId: string;
  threadId: string;
  cursor?: string;
  limit: number;
  direction?: 'before' | 'after';
}

/** Runner → Server: get tool call by ID */
export interface DataGetToolCall {
  type: 'data:get_tool_call';
  requestId: string;
  toolCallId: string;
}

/** Runner → Server: find tool call by messageId + name + input (dedup) */
export interface DataFindToolCall {
  type: 'data:find_tool_call';
  requestId: string;
  payload: {
    messageId: string;
    name: string;
    input: string;
  };
}

/**
 * A row the server reads from its database (a thread, or a message with its
 * tool calls) as the runner receives it: encoded as a protobuf Struct, so plain
 * JSON with the repository's column names as keys.
 */
export type WireRow = JsonObject;

// Server → Runner: query responses
export type ServerDataQueryResponse =
  | DataGetThreadResponse
  | DataGetThreadByExternalRequestIdResponse
  | DataGetThreadBySessionIdResponse
  | DataGetThreadWithMessagesResponse
  | DataGetThreadMessagesResponse
  | DataGetToolCallResponse
  | DataFindToolCallResponse;

export interface DataGetThreadResponse {
  type: 'data:get_thread_response';
  requestId: string;
  thread: WireRow | null;
}

export interface DataGetThreadByExternalRequestIdResponse {
  type: 'data:get_thread_by_external_request_id_response';
  requestId: string;
  thread: WireRow | null;
}

export interface DataGetThreadBySessionIdResponse {
  type: 'data:get_thread_by_session_id_response';
  requestId: string;
  thread: WireRow | null;
}

export interface DataGetThreadWithMessagesResponse {
  type: 'data:get_thread_with_messages_response';
  requestId: string;
  thread: WireRow | null;
}

export interface DataGetThreadMessagesResponse {
  type: 'data:get_thread_messages_response';
  requestId: string;
  messages: WireRow[];
  hasMore: boolean;
  hasMoreAfter?: boolean;
  /** Full message count for the thread. */
  total?: number;
  /** Number of messages before the loaded window. */
  windowStart?: number;
  /** User message that owns the first loaded section when it sits before the window. */
  leadingUserMessage?: WireRow;
}

export interface DataGetToolCallResponse {
  type: 'data:get_tool_call_response';
  requestId: string;
  toolCall: { id: string; name: string; input: string | null; output?: string | null } | null;
}

export interface DataFindToolCallResponse {
  type: 'data:find_tool_call_response';
  requestId: string;
  toolCall: { id: string } | null;
}

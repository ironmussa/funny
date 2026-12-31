import type {
  ActiveAgentSnapshot,
  ApprovedCall,
  LiveTurn,
  PermissionDecision,
  SteerRefusal,
} from '@funny/core/agents';
import type { AgentModel, AgentProvider, PermissionMode } from '@funny/shared';
import type { DomainError } from '@funny/shared/errors';
import type { Result, ResultAsync } from 'neverthrow';

import type { AgentMcpServers } from './agent-startup/load-mcp-servers.js';

type StartAgent = (
  threadId: string,
  prompt: string,
  cwd: string,
  model?: AgentModel,
  permissionMode?: PermissionMode,
  images?: unknown[],
  disallowedTools?: string[],
  allowedTools?: string[],
  provider?: AgentProvider,
  mcpServers?: AgentMcpServers,
  skipMessageInsert?: boolean,
  effort?: string,
  steer?: boolean,
  approvedCall?: ApprovedCall,
  replaceLive?: boolean,
) => ResultAsync<void, DomainError>;

/** The open turn of a thread's agent, as a message from another thread finds it. */
export interface OpenTurn extends LiveTurn {
  /** The agent asked its user something in this turn (a question, a plan, a permission). */
  awaitsUser: boolean;
}

export interface AgentRunnerControl {
  startAgent: StartAgent;
  stopAgent: (threadId: string) => ResultAsync<void, DomainError>;
  stopAllAgents: () => Promise<void>;
  isAgentRunning: (threadId: string) => boolean;
  cleanupThreadState: (threadId: string) => void;
  /** A live process that has not delivered its result; a warm process idling after it is not. */
  isTurnOpen: (threadId: string) => boolean;
  /** A start preparing the agent, before its process is spawned (`isAgentRunning` is still false). */
  isStarting: (threadId: string) => boolean;
  /** The thread's open turn, for a message that would cut it; null when none is open. */
  openTurn: (threadId: string) => OpenTurn | null;
  /** Redirect the open turn with `prompt`; on a refusal nothing was sent. */
  steerOpenTurn: (threadId: string, prompt: string) => Promise<Result<void, SteerRefusal>>;
  /** Snapshot the checkout for the rewind of the thread's latest user message. */
  checkpointLatestMessage: (threadId: string) => Promise<void>;
  /** The working directories of the agents running (a warm process included) or starting. */
  activeCwds: () => string[];
  extractActiveAgentSnapshot: () => ActiveAgentSnapshot;
  getSupportedSlashCommands: (threadId: string) => Set<string> | undefined;
  respondToPermission: (
    threadId: string,
    requestId: string,
    decision: PermissionDecision,
  ) => Promise<boolean>;
  getPendingPermission: (
    threadId: string,
    requestId: string,
  ) => { toolName: string; toolInput?: string } | undefined;
  /** The approved call with the input the agent sent (`AgentStateTracker.wholeCall`). */
  wholePermissionCall: (threadId: string, approved: ApprovedCall) => ApprovedCall;
  /** Stop a background task of the thread's live agent; false when it could not. */
  stopBackgroundTask: (threadId: string, taskId: string) => Promise<boolean>;
}

let control: AgentRunnerControl | undefined;

function currentControl(): AgentRunnerControl {
  if (!control) {
    throw new Error('Agent runner control has not been registered');
  }
  return control;
}

export function registerAgentRunnerControl(next: AgentRunnerControl): void {
  control = next;
}

export const startAgent: StartAgent = (...args) => currentControl().startAgent(...args);

export function stopAgent(threadId: string): ResultAsync<void, DomainError> {
  return currentControl().stopAgent(threadId);
}

export function stopAllAgents(): Promise<void> {
  return currentControl().stopAllAgents();
}

export function isAgentRunning(threadId: string): boolean {
  return currentControl().isAgentRunning(threadId);
}

/**
 * Whether a turn of the thread's agent is open. Unlike `isAgentRunning`, false
 * for a Codex or Claude process kept warm after its result.
 */
export function isTurnOpen(threadId: string): boolean {
  return currentControl().isTurnOpen(threadId);
}

/** Whether a start of the thread's agent is preparing, before its process is spawned. */
export function isAgentStarting(threadId: string): boolean {
  return currentControl().isStarting(threadId);
}

export function openTurn(threadId: string): OpenTurn | null {
  return currentControl().openTurn(threadId);
}

export function steerOpenTurn(
  threadId: string,
  prompt: string,
): Promise<Result<void, SteerRefusal>> {
  return currentControl().steerOpenTurn(threadId, prompt);
}

export function checkpointLatestMessage(threadId: string): Promise<void> {
  return currentControl().checkpointLatestMessage(threadId);
}

/**
 * The working directories of the agents running or starting. Only a read, unlike
 * `extractActiveAgentSnapshot`, which takes the agents out of this runner.
 */
export function activeAgentCwds(): string[] {
  return currentControl().activeCwds();
}

export function extractActiveAgentSnapshot(): ActiveAgentSnapshot {
  return currentControl().extractActiveAgentSnapshot();
}

export function getSupportedSlashCommands(threadId: string): Set<string> | undefined {
  return currentControl().getSupportedSlashCommands(threadId);
}

export function respondToPermission(
  threadId: string,
  requestId: string,
  decision: PermissionDecision,
): Promise<boolean> {
  return currentControl().respondToPermission(threadId, requestId, decision);
}

export function getPendingPermission(
  threadId: string,
  requestId: string,
): { toolName: string; toolInput?: string } | undefined {
  return currentControl().getPendingPermission(threadId, requestId);
}

export function wholePermissionCall(threadId: string, approved: ApprovedCall): ApprovedCall {
  return currentControl().wholePermissionCall(threadId, approved);
}

export function stopAgentBackgroundTask(threadId: string, taskId: string): Promise<boolean> {
  return currentControl().stopBackgroundTask(threadId, taskId);
}

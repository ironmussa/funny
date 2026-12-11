/**
 * Provider-agnostic agent process interfaces.
 * These are portable — no server-specific dependencies (no DB, WebSocket, HTTP).
 */

import type { AgentProvider } from '@funny/shared';

import type { CLIMessage, ClaudeProcessOptions, PermissionDecision } from './types.js';

// ── Agent process (provider-agnostic) ───────────────────────────

export interface IAgentProcess {
  on(event: 'message', listener: (msg: CLIMessage) => void): this;
  on(event: 'error', listener: (err: Error) => void): this;
  on(event: 'exit', listener: (code: number | null) => void): this;
  /**
   * Emitted when the underlying provider session becomes permanently
   * unusable for resume (e.g. a poisoned `thinking` block that the API
   * rejects on every continuation). The orchestrator responds by clearing
   * the persisted sessionId so the next message rebuilds context instead of
   * resuming the broken session.
   */
  on(event: 'session-invalidated', listener: () => void): this;
  removeAllListeners(event?: string): this;
  start(): void;
  kill(): Promise<void>;
  /**
   * Send a follow-up prompt on the same long-lived process. Only set by
   * adapters that support multi-turn (e.g., ACP-based providers that keep
   * the child process and ACP session alive across turns). When undefined,
   * the orchestrator must respawn the process to issue another prompt.
   *
   * `images` are attachments scoped to this single turn. Adapters forward
   * them only when the agent advertised `promptCapabilities.image`.
   *
   * Implementations should queue if a turn is already in flight.
   */
  sendPrompt?(prompt: string, images?: unknown[]): Promise<void>;
  /**
   * Cancel the in-flight turn (if any) and send a new prompt on the same
   * session. Implemented by ACP adapters that can call `session/cancel`.
   * The pending `prompt()` resolves with `stopReason: 'cancelled'`, the
   * turn lock releases, and the new prompt runs on the same warm session.
   *
   * `images` are attachments scoped to this single turn. Adapters forward
   * them only when the agent advertised `promptCapabilities.image`.
   *
   * Cancellation happens between tool calls — a tool already executing
   * runs to completion before the agent honors the cancel.
   */
  steerPrompt?(prompt: string, images?: unknown[]): Promise<void>;
  /**
   * Answer one active provider-native permission request without restarting
   * the agent. Undefined means this transport has no interactive approval
   * channel (for example Codex SDK's one-shot exec surface).
   */
  respondToPermission?(requestId: string, decision: PermissionDecision): Promise<boolean>;
  /** Metadata needed to persist an "allow always" project rule before a live
   * request is resumed. Only available while that request is still active. */
  getPendingPermission?(requestId: string): { toolName: string; toolInput?: string } | undefined;
  /**
   * Stop one of the background tasks the provider CLI runs for this process
   * (one it announced with `background_task_started`). Undefined for a
   * provider without them; false when the task could not be stopped.
   */
  stopBackgroundTask?(taskId: string): Promise<boolean>;
  readonly exited: boolean;
}

/** @deprecated Use IAgentProcess instead */
export type IClaudeProcess = IAgentProcess;

export interface AgentProcessOptions extends ClaudeProcessOptions {
  provider?: AgentProvider;
}

export interface IAgentProcessFactory {
  create(options: AgentProcessOptions): IAgentProcess;
}

/** @deprecated Use IAgentProcessFactory instead */
export type IClaudeProcessFactory = IAgentProcessFactory;

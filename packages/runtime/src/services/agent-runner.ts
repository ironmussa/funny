/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: core
 * @domain type: facade
 * @domain layer: application
 * @domain depends: AgentLifecycleManager, AgentEventRouter
 *
 * Thin facade that composes AgentLifecycleManager and AgentEventRouter.
 * Provides the backward-compatible singleton exports used throughout the runtime.
 */

import { setLogSink } from '@funny/core';
import { AgentOrchestrator, type ApprovedCall, defaultProcessFactory } from '@funny/core/agents';
import type { IAgentProcessFactory, SteerRefusal } from '@funny/core/agents';
import type { AgentProvider, AgentModel, PermissionMode } from '@funny/shared';
import type { DomainError } from '@funny/shared/errors';
import type { Result, ResultAsync } from 'neverthrow';

import { log } from '../lib/logger.js';
import { AgentEventRouter } from './agent-event-router.js';
import { AgentLifecycleManager } from './agent-lifecycle.js';
import { AgentMessageHandler, type ProjectLookup } from './agent-message-handler.js';
import {
  extractActiveAgentSnapshot,
  registerAgentRunnerControl,
  startAgent,
  stopAllAgents,
  type OpenTurn,
} from './agent-runner-control.js';
import type { AgentMcpServers } from './agent-startup/load-mcp-servers.js';
import { startSecretFileSweep } from './agent-startup/secret-files.js';
import { AgentStateTracker } from './agent-state.js';
import { IdleReaper } from './idle-reaper.js';
import type { IThreadManager, IWSBroker } from './server-interfaces.js';

// ── AgentRunner facade ────────────────────────────────────────

export class AgentRunner {
  private lifecycle: AgentLifecycleManager;
  private eventRouter: AgentEventRouter;
  private state: AgentStateTracker;
  private idleReaper?: IdleReaper;

  constructor(
    threadManager: IThreadManager,
    wsBroker: IWSBroker,
    processFactory: IAgentProcessFactory,
    getProject?: ProjectLookup,
    enableIdleReaper = false,
  ) {
    const orchestrator = new AgentOrchestrator(processFactory);
    const state = new AgentStateTracker((threadId) => orchestrator.isRunning(threadId));
    this.state = state;
    state.startAutoSweep();
    const messageHandler = new AgentMessageHandler(state, threadManager, wsBroker, getProject);

    this.eventRouter = new AgentEventRouter(
      orchestrator,
      state,
      messageHandler,
      threadManager,
      wsBroker,
    );

    this.lifecycle = new AgentLifecycleManager(
      orchestrator,
      threadManager,
      state,
      this.eventRouter,
    );

    // Wire up shared span context so event router can end spans on agent completion/failure
    this.eventRouter.setSpanContext(
      this.lifecycle.getRunSpans(),
      this.lifecycle.endRunSpan.bind(this.lifecycle),
    );

    // The idle reaper runs only for the long-lived default runner, not for
    // ephemeral instances (tests). It drives the orchestrator's reap API.
    if (enableIdleReaper) {
      this.idleReaper = new IdleReaper(orchestrator);
      this.idleReaper.start();
    }
  }

  /** Stop the idle reaper ticker (hot reload / shutdown). No-op if disabled. */
  stopIdleReaper(): void {
    this.idleReaper?.stop();
  }

  startAgent(
    threadId: string,
    prompt: string,
    cwd: string,
    model?: AgentModel,
    permissionMode?: PermissionMode,
    images?: any[],
    disallowedTools?: string[],
    allowedTools?: string[],
    provider?: AgentProvider,
    mcpServers?: AgentMcpServers,
    skipMessageInsert?: boolean,
    effort?: string,
    steer?: boolean,
    approvedCall?: ApprovedCall,
    replaceLive?: boolean,
  ): ResultAsync<void, DomainError> {
    return this.lifecycle.startAgent(
      threadId,
      prompt,
      cwd,
      model,
      permissionMode,
      images,
      disallowedTools,
      allowedTools,
      provider,
      mcpServers,
      skipMessageInsert,
      effort,
      steer,
      approvedCall,
      replaceLive,
    );
  }

  openTurn(threadId: string): OpenTurn | null {
    return this.lifecycle.openTurn(threadId);
  }

  steerOpenTurn(threadId: string, prompt: string): Promise<Result<void, SteerRefusal>> {
    return this.lifecycle.steerOpenTurn(threadId, prompt);
  }

  checkpointLatestMessage(threadId: string): Promise<void> {
    return this.lifecycle.checkpointLatestMessage(threadId);
  }

  stopAgent(threadId: string): ResultAsync<void, DomainError> {
    return this.lifecycle.stopAgent(threadId);
  }

  isAgentRunning(threadId: string): boolean {
    return this.lifecycle.isAgentRunning(threadId);
  }

  /** Whether a start of the thread's agent is preparing, before its process is spawned. */
  isStarting(threadId: string): boolean {
    return this.lifecycle.isStarting(threadId);
  }

  /** The working directories of the agents running or starting. */
  activeCwds(): string[] {
    return this.lifecycle.activeCwds();
  }

  /**
   * Whether a turn of the thread's agent is open: a start preparing it, or a
   * live process that has not delivered its result. A warm process idling
   * after its result is not a turn.
   */
  isTurnOpen(threadId: string): boolean {
    if (this.lifecycle.isStarting(threadId)) return true;
    return this.lifecycle.isAgentRunning(threadId) && !this.state.resultReceived.has(threadId);
  }

  /** End a run a command held (`AgentEventRouter.completeHeldRun`). */
  completeHeldRun(threadId: string): Promise<boolean> {
    return this.eventRouter.completeHeldRun(threadId);
  }

  cleanupThreadState(threadId: string): void {
    this.lifecycle.cleanupThreadState(threadId);
  }

  async stopAllAgents(): Promise<void> {
    return this.lifecycle.stopAllAgents();
  }

  extractActiveAgentSnapshot(): ReturnType<AgentLifecycleManager['extractActiveAgentSnapshot']> {
    return this.lifecycle.extractActiveAgentSnapshot();
  }

  /**
   * Slash commands the SDK reported for this thread (names without leading
   * slash), or `undefined` if none captured yet (no run this process lifetime).
   * `undefined` means "can't validate" — callers should allow through.
   */
  getSupportedSlashCommands(threadId: string): Set<string> | undefined {
    return this.state.supportedSlashCommands.get(threadId);
  }

  async respondToPermission(
    threadId: string,
    requestId: string,
    decision: import('@funny/core/agents').PermissionDecision,
  ): Promise<boolean> {
    const accepted = await this.lifecycle.respondToPermission(threadId, requestId, decision);
    if (accepted) this.state.structuredPermissionRequests.delete(threadId);
    return accepted;
  }

  getPendingPermission(
    threadId: string,
    requestId: string,
  ): { toolName: string; toolInput?: string } | undefined {
    return this.lifecycle.getPendingPermission(threadId, requestId);
  }

  wholePermissionCall(threadId: string, approved: ApprovedCall): ApprovedCall {
    return this.state.wholeCall(threadId, approved);
  }

  stopBackgroundTask(threadId: string, taskId: string): Promise<boolean> {
    return this.lifecycle.stopBackgroundTask(threadId, taskId);
  }
}

// ── Default singleton (backward-compatible exports) ─────────────

import { registerHeldRunPort } from './agent-job-manager.js';
import { createRemoteThreadManager } from './remote-thread-manager.js';
import { wsBroker } from './ws-broker.js';

const threadManager: IThreadManager = createRemoteThreadManager();
const defaultRunner = new AgentRunner(
  threadManager,
  wsBroker,
  defaultProcessFactory,
  undefined,
  true, // enable the idle reaper on the long-lived default runner
);

registerAgentRunnerControl({
  startAgent: defaultRunner.startAgent.bind(defaultRunner),
  stopAgent: defaultRunner.stopAgent.bind(defaultRunner),
  stopAllAgents: defaultRunner.stopAllAgents.bind(defaultRunner),
  isAgentRunning: defaultRunner.isAgentRunning.bind(defaultRunner),
  cleanupThreadState: defaultRunner.cleanupThreadState.bind(defaultRunner),
  isTurnOpen: defaultRunner.isTurnOpen.bind(defaultRunner),
  isStarting: defaultRunner.isStarting.bind(defaultRunner),
  openTurn: defaultRunner.openTurn.bind(defaultRunner),
  steerOpenTurn: defaultRunner.steerOpenTurn.bind(defaultRunner),
  checkpointLatestMessage: defaultRunner.checkpointLatestMessage.bind(defaultRunner),
  activeCwds: defaultRunner.activeCwds.bind(defaultRunner),
  extractActiveAgentSnapshot: defaultRunner.extractActiveAgentSnapshot.bind(defaultRunner),
  getSupportedSlashCommands: defaultRunner.getSupportedSlashCommands.bind(defaultRunner),
  respondToPermission: defaultRunner.respondToPermission.bind(defaultRunner),
  getPendingPermission: defaultRunner.getPendingPermission.bind(defaultRunner),
  wholePermissionCall: defaultRunner.wholePermissionCall.bind(defaultRunner),
  stopBackgroundTask: defaultRunner.stopBackgroundTask.bind(defaultRunner),
});

registerHeldRunPort({
  isTurnOpen: defaultRunner.isTurnOpen.bind(defaultRunner),
  complete: defaultRunner.completeHeldRun.bind(defaultRunner),
});

export { startAgent };

// Secret files of answered requests (agent-secret-requests) live 24 hours.
const stopSecretFileSweep = startSecretFileSweep();

// ── Bridge core debug logs to Winston/OTLP ──────────────────
setLogSink((level, namespace, message, data) => {
  log[level](message, { namespace: `core:${namespace}`, ...data });
});

// ── Self-register with ShutdownManager ──────────────────────
import { shutdownManager, ShutdownPhase } from './shutdown-manager.js';
shutdownManager.register(
  'agent-runner',
  async (mode) => {
    // Stop the sweep ticker so a reload doesn't leave a second one running
    // (start() also dedupes via a global handle as a backstop).
    defaultRunner.stopIdleReaper();
    stopSecretFileSweep();
    if (mode === 'hotReload') {
      const snapshot = extractActiveAgentSnapshot();
      if (snapshot.agents.size > 0) {
        globalThis.__funnyActiveAgentSnapshot = snapshot;
        log.info(`Preserved ${snapshot.agents.size} agent(s) for next instance`, {
          namespace: 'agent',
        });
      } else {
        await stopAllAgents();
      }
    } else {
      await stopAllAgents();
    }
  },
  ShutdownPhase.SERVICES,
);

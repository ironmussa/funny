/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 * @domain emits: agent:started
 * @domain depends: AgentOrchestrator, ThreadManager, AgentStateTracker, ThreadEventBus
 *
 * Manages agent start/stop lifecycle, context recovery, prompt assembly,
 * memory injection, and process adoption across hot-reloads.
 */

import type {
  ActiveAgentSnapshot,
  AgentOrchestrator,
  ApprovedCall,
  SteerRefusal,
} from '@funny/core/agents';
import { reapOrphanedAgents, resolvePermissionApprovalCapability } from '@funny/core/agents';
import { getDiffSummary } from '@funny/core/git';
import type { AgentProvider, AgentModel, PermissionMode, ThreadStatus } from '@funny/shared';
import { internal, type DomainError, errorMessage as caughtMessage } from '@funny/shared/errors';
import { isAutoModel } from '@funny/shared/models';
import { createSecretRedactor } from '@funny/shared/project-secrets';
import { getResumeSystemPrefix } from '@funny/shared/thread-machine';
import type { ThreadEvent } from '@funny/shared/thread-machine';
import { ResultAsync, type Result } from 'neverthrow';

import { log } from '../lib/logger.js';
import { clearThreadTrace, metric, setThreadTrace, startSpan } from '../lib/telemetry.js';
import { isString } from '../lib/value-guards.js';
import { stripInlineReferencedContent } from '../utils/file-mentions.js';
import type { AgentEventRouter } from './agent-event-router.js';
import { revokeAgentMcpHttp } from './agent-mcp-http.js';
import type { OpenTurn } from './agent-runner-control.js';
import { AutoModels, followAuto } from './agent-startup/auto-model.js';
import { shouldForceColdPathRecovery } from './agent-startup/cold-path-guard.js';
import {
  createLaunchInputsLoader,
  type LaunchInputsLoader,
} from './agent-startup/launch-inputs.js';
import {
  planLaunch,
  planSession,
  planWorkspace,
  type LaunchSessionInput,
  type WorkspacePlan,
} from './agent-startup/launch-plan.js';
import type { AgentMcpServers } from './agent-startup/load-mcp-servers.js';
import {
  buildBypassExecutor,
  buildPermissionRuleLookup,
} from './agent-startup/permission-hooks.js';
import { ensureLazyCwd, syncWorktreeProjectAssets } from './agent-startup/prepare-workspace.js';
import { recoverThreadContext } from './agent-startup/recover-context.js';
import {
  captureRewindCheckpoint,
  captureLatestMessageCheckpoint,
} from './agent-startup/rewind-checkpoint.js';
import type { AgentStateTracker } from './agent-state.js';
import { usableAssetsDir } from './assets-dir.js';
import { noteRunSecrets } from './job-secrets.js';
import { isSandboxRunner } from './sandbox-runner.js';
import type { IThreadManager, RuntimeThreadRecord } from './server-interfaces.js';
import { getServices } from './service-registry.js';
import { runsInSandbox } from './thread-context.js';
import { threadEventBus } from './thread-event-bus.js';
import { isRewinding } from './thread-service/rewind-claims.js';
import { transitionStatus } from './thread-status-machine.js';
import { unenforceableLimits } from './tool-policy.js';
import { isWorktreeBeingRemoved } from './worktree-reservations.js';

type StartProject = Awaited<ReturnType<ReturnType<typeof getServices>['projects']['getProject']>>;

type ResumeReason = Parameters<typeof getResumeSystemPrefix>[0];

interface StartContext {
  thread: RuntimeThreadRecord | undefined;
  project: StartProject;
  /** The session the launch plan resumes or starts (`planSession`). */
  session: LaunchSessionInput;
  needsRecovery: boolean;
  isPostMerge: boolean;
}

/** The caller's start arguments, bundled so the start sequence takes one object. */
interface StartRequest {
  threadId: string;
  prompt: string;
  cwd: string;
  model: AgentModel;
  permissionMode: PermissionMode;
  images?: any[];
  /**
   * A trusted creator's lists for this start (an automation, a factory step, a
   * pipeline), applied on top of the thread's tool policy; never a browser's.
   */
  disallowedTools?: string[];
  allowedTools?: string[];
  /** The call the owner just approved: it runs once in this restart, and only it. */
  approvedCall?: ApprovedCall;
  /** Cut the live turn even when its process could take the prompt (`StartAgentOptions.replaceLive`). */
  replaceLive?: boolean;
  provider: AgentProvider;
  mcpServers?: AgentMcpServers;
  skipMessageInsert?: boolean;
  effort?: string;
  steer?: boolean;
  /** This start replays one whose resumed session was lost; it is not replayed again. */
  lostSessionReplay?: boolean;
}

/** State produced by the running-transition, forwarded to the start sequence. */
interface StartState {
  currentThread: RuntimeThreadRecord | undefined;
  newStatus: ThreadStatus;
  resumeReason: ResumeReason;
  ownerId: string | undefined;
  /** The prompt of this start is a stored message, so its turn can have an outcome. */
  promptStored: boolean;
}

function logResumeContext(info: {
  threadId: string;
  newStatus: ThreadStatus;
  resumeReason: ResumeReason | undefined;
  ctx: StartContext;
  systemPrefix: string | undefined;
}): void {
  const { ctx, systemPrefix } = info;
  log.info('startAgent resume context', {
    namespace: 'agent',
    threadId: info.threadId,
    newStatus: info.newStatus,
    resumeReason: info.resumeReason ?? 'none',
    isResume: !!ctx.session.sessionId,
    isPostMerge: ctx.isPostMerge,
    needsRecovery: ctx.needsRecovery,
    effectiveSessionId: ctx.session.sessionId ?? 'none',
    dbSessionId: ctx.thread?.sessionId ?? 'none',
    systemPrefixPreview: systemPrefix ? systemPrefix.slice(0, 80) : 'none',
  });
}

// What a `bun --watch` restart hands to the next instance (agent-runner's hot-reload
// shutdown hook writes the snapshot; adoptSurvivingProcesses reads and clears it).
declare global {
  var __funnyActiveAgentSnapshot: ActiveAgentSnapshot | undefined;
  /** The bare process map that older instances handed over. */
  var __funnyActiveAgents: ActiveAgentSnapshot['agents'] | undefined;
}

/** A start that has not handed its process to the orchestrator yet. */
interface StartInFlight {
  /** Where the caller asked the agent to run. */
  cwd: string;
  /** Set by a stop; the start ends at its next checkpoint without a process. */
  stopped: boolean;
  /** Resolves once the start has settled, however it ended. */
  settled: Promise<void>;
  settle: () => void;
}

/** Thrown at a start's checkpoint once a stop asked it to end. Not a failure. */
class StartStopped extends Error {
  constructor() {
    super('agent start stopped');
  }
}

export class AgentLifecycleManager {
  private runSpans = new Map<string, ReturnType<typeof startSpan>>();
  /** The last start of each thread, replayed once when its resumed session is lost. */
  private lastStarts = new Map<string, StartRequest>();
  private autoModels = new AutoModels();
  /**
   * The starts of each thread that have not handed their process to the
   * orchestrator yet. A stop that arrives meanwhile marks them stopped and
   * waits for them to settle (`stopAgentImpl`), so it cannot be lost: before
   * the hand-off the orchestrator has no process to kill and the start would
   * spawn one after it.
   */
  private startsInFlight = new Map<string, Set<StartInFlight>>();
  /** A finished run has nothing left to replay. */
  private readonly forgetFinishedStart = ({ threadId }: { threadId: string }): void => {
    this.lastStarts.delete(threadId);
  };

  constructor(
    private orchestrator: AgentOrchestrator,
    private threadManager: IThreadManager,
    private state: AgentStateTracker,
    private eventRouter: AgentEventRouter,
    /** What a start loads before its launch is planned; tests give fixed inputs. */
    private launchInputs: LaunchInputsLoader = createLaunchInputsLoader(),
  ) {
    this.orchestrator.on('agent:resume-lost', (threadId: string) => {
      void this.restartWithRecoveredContext(threadId);
    });
    this.orchestrator.on('agent:reaped', (threadId: string) => {
      // The process that held the MCP bearer token is gone, so the grant (and its tool
      // context) can go. A start being prepared may already hold the same token.
      if (!this.isStarting(threadId)) revokeAgentMcpHttp(threadId);
    });
    threadEventBus.on('agent:completed', this.forgetFinishedStart);
    threadEventBus.on('agent:turn-ended', this.forgetFinishedStart);
    // Adopt agents preserved across an in-process hot-reload (globalThis snapshot)...
    this.adoptSurvivingProcesses();
    // ...then reap agents leaked by a FULL restart, where the snapshot was lost
    // and their processes orphaned. Adopted/live agents are owned by this (alive)
    // PID, so the reaper keeps them; only owner-dead orphans are killed.
    try {
      const reaped = reapOrphanedAgents((pids) =>
        log.warn(`Reaped ${pids.length} orphaned agent process(es) from a previous runtime`, {
          namespace: 'agent',
          pids,
        }),
      );
      if (reaped > 0) metric('agent.orphans_reaped', reaped, { unit: '1' });
    } catch (err) {
      log.warn('Orphaned-agent reaper failed', {
        namespace: 'agent',
        error: caughtMessage(err),
      });
    }
  }

  /** Access the run spans map (shared with AgentEventRouter) */
  getRunSpans(): Map<string, ReturnType<typeof startSpan>> {
    return this.runSpans;
  }

  /** End a run span and clean up trace context */
  endRunSpan(threadId: string, status: 'ok' | 'error', errorMsg?: string): void {
    const span = this.runSpans.get(threadId);
    if (span) {
      span.end(status, errorMsg);
      this.runSpans.delete(threadId);
    }
    clearThreadTrace(threadId);
    metric('agents.running', this.runSpans.size, { unit: '1', type: 'gauge' });
  }

  /** Forward one structured provider permission decision to the current live
   * process. A false response is intentionally a stale/mismatched request. */
  async respondToPermission(
    threadId: string,
    requestId: string,
    decision: import('@funny/core/agents').PermissionDecision,
  ): Promise<boolean> {
    return this.orchestrator.respondToPermission(threadId, requestId, decision);
  }

  getPendingPermission(
    threadId: string,
    requestId: string,
  ): { toolName: string; toolInput?: string } | undefined {
    return this.orchestrator.getPendingPermission(threadId, requestId);
  }

  /** Stop a background task of the thread's live agent (`agent-task-jobs.ts`). */
  stopBackgroundTask(threadId: string, taskId: string): Promise<boolean> {
    return this.orchestrator.stopBackgroundTask(threadId, taskId);
  }

  // ── Start ──────────────────────────────────────────────────────

  /**
   * Start (or steer) the agent of a thread. Every start failure comes back as
   * an `Err`, never a rejection (#230). A failure after the thread turned
   * `running` has already marked it failed and closed its run span, so a
   * caller only decides what else to do (log, re-enqueue, answer an error).
   */
  startAgent(
    threadId: string,
    prompt: string,
    cwd: string,
    model: AgentModel = 'sonnet',
    permissionMode: PermissionMode = 'autoEdit',
    images?: any[],
    disallowedTools?: string[],
    allowedTools?: string[],
    provider: AgentProvider = 'claude',
    mcpServers?: AgentMcpServers,
    skipMessageInsert?: boolean,
    effort?: string,
    /** Steer the live turn (interrupt + redirect) instead of respawning.
     *  Set by the caller when sending to a running thread in 'steer' mode. */
    steer?: boolean,
    /** The call the owner just approved (`approveToolCall`): it runs once in this restart. */
    approvedCall?: ApprovedCall,
    /** Cut the open turn: a message another thread sent to interrupt it. */
    replaceLive?: boolean,
  ): ResultAsync<void, DomainError> {
    const req: StartRequest = {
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
    };
    return ResultAsync.fromPromise(this.startAgentImpl(req), (error) =>
      internal(errorMessage(error, `Failed to start ${provider} agent process`)),
    );
  }

  /**
   * A resumed session failed at once (0 turns), typically because the agent's
   * account changed and the session is not its own. The session is cleared and
   * the same message is started again with the conversation history rebuilt
   * into its prompt, so the user does not have to re-send it. Once per message:
   * the replay starts fresh (no session), and a missing start fails the run.
   */
  private async restartWithRecoveredContext(threadId: string): Promise<void> {
    const last = this.lastStarts.get(threadId);
    this.lastStarts.delete(threadId);
    if (!last || last.lostSessionReplay) {
      log.warn('Resumed session lost with no start to replay', {
        namespace: 'agent',
        threadId,
        alreadyReplayed: !!last?.lostSessionReplay,
      });
      this.endRunSpan(threadId, 'error', 'session resume lost');
      try {
        const thread = await this.threadManager.getThread(threadId);
        await this.failStart(
          threadId,
          thread?.userId,
          'Session resume failed (0 turns). Re-send your message to continue with full conversation context.',
          true,
        );
      } catch (err) {
        log.error('Failed to mark the thread failed after a lost session', {
          namespace: 'agent',
          threadId,
          error: caughtMessage(err),
        });
      }
      return;
    }

    log.warn('Resumed session lost — restarting with recovered context', {
      namespace: 'agent',
      threadId,
      provider: last.provider,
    });
    metric('agent.resume_lost_recovered', 1, {
      unit: '1',
      type: 'sum',
      attributes: { provider: last.provider },
    });
    this.endRunSpan(threadId, 'error', 'session resume lost');
    try {
      // Written here (not only by the router's session-cleared handler) so the
      // replay reads it: the next start rebuilds the history into its prompt.
      await this.threadManager.updateThread(threadId, {
        sessionId: null,
        contextRecoveryReason: 'stale-session',
      });
    } catch (err) {
      log.error('Failed to clear the lost session before replay', {
        namespace: 'agent',
        threadId,
        error: caughtMessage(err),
      });
    }
    // The user message is already stored; the start failure path marks the
    // thread failed if the replay cannot start.
    await this.startAgentImpl({
      ...last,
      skipMessageInsert: true,
      steer: false,
      lostSessionReplay: true,
    }).catch(() => {});
  }

  private async startAgentImpl(req: StartRequest): Promise<void> {
    const { threadId, prompt, model, permissionMode, images, provider, skipMessageInsert } = req;
    // Its worktree is being removed (`worktree-reservations`): the folder is
    // about to go, so no agent starts in it.
    if (isWorktreeBeingRemoved(threadId)) {
      throw new Error("The thread's worktree is being removed");
    }
    // Its files and messages are being taken back (`rewind-claims`). A wake
    // waits for the rewind before it gets here; any other start is refused.
    if (isRewinding(threadId)) {
      throw new Error('The thread is being rewound');
    }
    this.lastStarts.set(threadId, req);
    log.info('startAgent called', {
      namespace: 'agent',
      threadId,
      model,
      permissionMode,
      provider,
      hasImages: !!images?.length,
      skipMessageInsert: !!skipMessageInsert,
      // Only the length: `prompt` is the agent-ready prompt, with the contents
      // of referenced files inlined, and logs reach telemetry (#182).
      promptLength: prompt.length,
    });

    const start = this.trackStart(threadId, req.cwd);
    try {
      await this.startTracked(req, start);
    } catch (err) {
      if (err instanceof StartStopped) {
        log.info('Agent start stopped before its process was launched', {
          namespace: 'agent',
          threadId,
        });
        return;
      }
      throw err;
    } finally {
      this.untrackStart(threadId, start);
    }
  }

  private trackStart(threadId: string, cwd: string): StartInFlight {
    let settle!: () => void;
    const settled = new Promise<void>((resolve) => (settle = resolve));
    const start: StartInFlight = { cwd, stopped: false, settled, settle };
    let starts = this.startsInFlight.get(threadId);
    if (!starts) this.startsInFlight.set(threadId, (starts = new Set()));
    starts.add(start);
    return start;
  }

  private untrackStart(threadId: string, start: StartInFlight): void {
    const starts = this.startsInFlight.get(threadId);
    starts?.delete(start);
    if (starts?.size === 0) this.startsInFlight.delete(threadId);
    start.settle();
  }

  private async startTracked(req: StartRequest, start: StartInFlight): Promise<void> {
    const { threadId, provider } = req;
    const checkpoint = () => {
      if (start.stopped) throw new StartStopped();
    };
    // A permission request still waiting is abandoned by this start: a live
    // process cancels it on the follow-up, a respawn kills it. Expire its
    // durable row before the run state forgets it, so a reload cannot show it.
    await this.eventRouter.expireStructuredPermission(threadId);
    checkpoint();
    // The card's text may be cut short: the pending request has the whole input.
    if (req.approvedCall) req.approvedCall = this.state.wholeCall(threadId, req.approvedCall);
    // Clear stale DB-mapping state from previous runs
    this.state.clearRunState(threadId);

    const begun = await this.transitionToRunning(req);
    const ownerId = begun.currentThread?.userId;
    const startState: StartState = { ...begun, ownerId, promptStored: !!req.skipMessageInsert };
    checkpoint();
    this.emitStartup(threadId, ownerId, 'preparing');

    // Once the thread is `running`, ANY failure before the agent process is
    // handed off has to drive it back to `failed` and close the run span.
    // Previously only `launchAgent` did that, so a throw earlier in the start
    // (insertMessage, context load, workspace prep, tooling, env build, …) left
    // the thread stuck `running` with its span open (#195). This one failure
    // path covers the whole start sequence.
    try {
      await this.runStartSequence(req, startState, checkpoint);
    } catch (err: any) {
      if (err instanceof StartStopped) {
        // Not a failure: the stop that waits for this start ends the thread.
        this.endRunSpan(threadId, 'ok', 'stopped during start');
        throw err;
      }
      // Close the span (a no-op if it never opened) and mark the thread failed
      // before re-throwing (`startAgent` turns it into an `Err`), so no start
      // failure leaves the thread `running`.
      this.endRunSpan(threadId, 'error', err?.message);
      const message = err?.message || `Failed to start ${provider} agent process`;
      log.error(`Failed to start ${provider} agent`, {
        namespace: 'agent',
        threadId,
        error: message,
      });
      await this.failStart(threadId, ownerId, message, startState.promptStored);
      throw err;
    }
  }

  /**
   * The start sequence from the user-message insert through handing the process
   * to the orchestrator. Any throw here is caught by `startAgent`'s single
   * failure path (#195), an unresolvable cwd included.
   */
  private async runStartSequence(
    requested: StartRequest,
    startState: StartState,
    checkpoint: () => void,
  ): Promise<void> {
    const { threadId, prompt, model, permissionMode } = requested;
    const { currentThread, resumeReason } = startState;
    let cwd = requested.cwd;

    // Save user message in DB (skip when a draft message already exists).
    // The `prompt` we receive here is the agent-ready prompt (with file/symbol
    // contents inlined when references were used). Persist a path-only version
    // so the UI renders chips instead of dumping the full source files.
    if (!requested.skipMessageInsert) {
      await this.threadManager.insertMessage({
        threadId,
        role: 'user',
        content: stripInlineReferencedContent(prompt),
        images: requested.images ? JSON.stringify(requested.images) : null,
        model,
        permissionMode,
        effort: requested.effort,
      });
      startState.promptStored = true;
    }

    // Before the session is looked at: another provider cannot resume it.
    const req = await this.autoModels.applyTo(requested, currentThread);
    checkpoint();
    const sessionThread = await followAuto(this.threadManager, currentThread, model, req.provider);

    await this.guardColdPathSession(threadId, sessionThread, req);
    checkpoint();

    const ctx = await this.loadStartContext(threadId, prompt, resumeReason);
    const { thread, project } = ctx;
    checkpoint();

    // Centralized cwd resolution — covers scratch / worktree / normal threads.
    // The caller passes a best-effort cwd, but `resolveThreadCwd` (through
    // `planWorkspace`) is the source of truth (see scratch-threads design D3).
    if (thread) {
      const workspace = this.planWorkspaceOrThrow(threadId, thread, project);
      cwd = workspace.cwd;
      await this.prepareWorkspace(threadId, thread, workspace);
      checkpoint();
    }

    await this.prepareAndLaunch(req, startState, ctx, cwd, checkpoint);
  }

  /**
   * The tail of the start sequence: resolve the agent profile, tooling and
   * system prefix, emit the running status, open the run span, build the agent
   * env and hand the process to the orchestrator. A throw here still unwinds
   * through `startAgent`'s single failure path (#195).
   */
  private async prepareAndLaunch(
    req: StartRequest,
    startState: StartState,
    ctx: StartContext,
    cwd: string,
    checkpoint: () => void,
  ): Promise<void> {
    const { threadId, model, permissionMode, provider } = req;
    const { newStatus, resumeReason, ownerId } = startState;
    const { thread, project } = ctx;

    this.emitStartup(threadId, ownerId, 'tooling');
    const { profile, tooling, tools } = await this.launchInputs.loadTooling({
      threadId,
      thread,
      projectPath: project?.path,
      provider,
      permissionMode,
      mcpServers: req.mcpServers,
      override: { allowedTools: req.allowedTools, disallowedTools: req.disallowedTools },
      cwd,
    });
    const unenforceable = unenforceableLimits(req, tools, thread);
    if (unenforceable) throw new Error(unenforceable);

    // Per-user browser-previewable assets dir. Computed here so we can tell the
    // agent about it in the system prefix; buildAgentEnv exports it as
    // FUNNY_ASSETS_DIR.
    const userId = thread?.userId;
    const assetsDir = userId ? usableAssetsDir(userId) : undefined;

    // Logged only: the prefix the agent gets (with its secret names) comes from planLaunch.
    const { systemPrefix } = planSession({
      session: ctx.session,
      thread,
      assetsDir,
      secrets: [],
    });
    logResumeContext({ threadId, newStatus, resumeReason, ctx, systemPrefix });

    checkpoint();
    this.emitRunningStatus(threadId, ownerId, provider);
    this.beginRunSpan(threadId, model, provider, permissionMode);

    // The GitHub token, the read-only start, the project secrets, per-user API
    // keys and git identity, and the factory's git configuration.
    this.state.secretRedactors.delete(threadId);
    const environment = await this.launchInputs.loadEnvironment({
      threadId,
      thread,
      cwd,
      provider,
      assetsDir,
    });
    // What the run stores and shows is redacted of the secrets it starts with.
    // Also of the thread's secret files (agent-secret-requests), which never
    // enter the environment.
    const redacted = [...environment.secrets, ...environment.secretFileValues];
    noteRunSecrets(threadId, redacted);
    if (redacted.length > 0) {
      this.state.secretRedactors.set(threadId, createSecretRedactor(redacted));
    }

    // The order of the environment layers is decided there, and only there.
    const plan = planLaunch({
      request: { ...req, allowedTools: tools.allowedTools, toolPolicy: tools.policy },
      thread,
      project,
      cwd,
      session: ctx.session,
      assetsDir,
      profile,
      tooling,
      ...environment,
      inheritedGitConfigCount: process.env.GIT_CONFIG_COUNT,
    });

    // Record (or clear) the agent profile the run uses.
    await this.threadManager.updateThread(threadId, plan.profileRecord);
    checkpoint();

    const { ruleLookup, bypassCwd } = plan.permissions;
    await this.launchAgent(
      {
        ...plan.options,
        permissionRuleLookup: ruleLookup
          ? buildPermissionRuleLookup(threadId, ruleLookup.userId, ruleLookup.projectPath)
          : undefined,
        bypassExecutor: buildBypassExecutor(bypassCwd),
      },
      thread,
    );
  }

  /** Tells the thread's viewers which step of the start the runner is on. */
  private emitStartup(
    threadId: string,
    ownerId: string | undefined,
    phase: 'preparing' | 'tooling',
  ): void {
    if (!ownerId) return;
    this.eventRouter.emitWSToUser(threadId, ownerId, 'agent:startup', { phase });
  }

  // ── Start phases ───────────────────────────────────────────────

  /**
   * Re-read the thread (for the session ID to resume), recover context and
   * inject the project-level system prompt.
   */
  private async loadStartContext(
    threadId: string,
    prompt: string,
    resumeReason: ResumeReason,
  ): Promise<StartContext> {
    // Read session ID from DB for resume
    const thread = await this.threadManager.getThread(threadId);

    // Context recovery (post-merge or model/provider change)
    const recovered = await recoverThreadContext({
      threadId,
      prompt,
      thread,
      threadManager: this.threadManager,
    });

    // Derive system prefix from the machine's resumeReason
    const isPostMerge = !!thread?.mergedAt;
    const resumePrefix = getResumeSystemPrefix(resumeReason, isPostMerge);

    // Inject project-level system prompt
    const project = thread?.projectId
      ? await getServices().projects.getProject(thread.projectId)
      : undefined;
    return {
      thread,
      project,
      // The project instructions are added to the prompt by `planSession`.
      session: {
        prompt: recovered.effectivePrompt,
        sessionId: recovered.effectiveSessionId,
        resumePrefix,
        projectSystemPrompt: project?.systemPrompt,
        recoveredImages: recovered.recoveredImages,
      },
      needsRecovery: recovered.needsRecovery,
      isPostMerge,
    };
  }

  /** Drive the thread status machine to its running state and persist it. */
  private async transitionToRunning({ threadId, provider, model }: StartRequest) {
    // Transition the thread status via the state machine
    const currentThread = await this.threadManager.getThread(threadId);
    // Whatever asked for it (a watcher, a job's end, a request): the agent of a
    // sandbox thread never starts on another machine. Checked before the first
    // write, so the thread's own runner keeps its state.
    if (currentThread && runsInSandbox(currentThread) && !isSandboxRunner()) {
      throw new Error('This thread runs in its own sandbox: its agent cannot start on this runner');
    }

    // Pre-cache userId so emitWSToUser doesn't hit the DB on every streaming event
    if (currentThread?.userId) {
      this.state.threadUserIds.set(threadId, currentThread.userId);
    }
    // SAFETY: threads.status is only written from thread state machine results (or is
    // absent for a thread not yet started), so the stored string is a ThreadStatus.
    const currentStatus = (currentThread?.status ?? 'pending') as ThreadStatus;
    const startEvent = this.pickStartEvent(currentStatus);

    log.debug('startAgent state machine input', {
      namespace: 'agent',
      threadId,
      currentStatus,
      startEventType: startEvent.type,
      hasSessionId: !!currentThread?.sessionId,
    });

    const { status: newStatus, resumeReason } = transitionStatus(
      threadId,
      startEvent,
      currentStatus,
      currentThread?.cost ?? 0,
    );

    // Update thread status + provider in DB, reset completedAt when restarting
    await this.threadManager.updateThread(threadId, {
      status: newStatus,
      // The automatic model chooses it later; the request's may be an older turn's.
      ...(!isAutoModel(model) && { provider }),
      completedAt: null,
    });

    return { currentThread, newStatus, resumeReason };
  }

  /**
   * Cold-path session protection: if the thread has a persisted sessionId
   * but the agent process for it is gone (server restart, crash, manual
   * stop, watcher reload), force context recovery instead of letting ACP
   * providers attempt `session/load`. Those providers can stream conversation
   * history back as fire-and-forget notifications that race with the
   * loadSession response promise; the late notifications
   * get translated as new session updates and duplicate every prior
   * assistant message and tool call in the DB. Rebuilding the prompt from
   * DB-side context (via `recoverThreadContext`) gives the agent
   * equivalent continuity without triggering the replay race.
   *
   * The Claude, Codex, and Pi SDK integrations — and Antigravity (`agy acp`),
   * which supports ACP `session/resume` without history replay — resume without
   * that race, so they are exempted. Forcing recovery there discards native
   * session state and invalidates the prompt cache on every restart/follow-up.
   */
  private async guardColdPathSession(
    threadId: string,
    currentThread: RuntimeThreadRecord | undefined,
    { provider, replaceLive }: Pick<StartRequest, 'provider' | 'replaceLive'>,
  ): Promise<void> {
    const forceRecovery = shouldForceColdPathRecovery({
      thread: currentThread,
      // A process about to be replaced holds no session to continue on.
      isRunning: !replaceLive && this.orchestrator.isRunning(threadId),
      provider,
    });
    if (!forceRecovery) return;

    log.info('Cold-path session: forcing recovery to avoid loadSession replay race', {
      namespace: 'agent',
      threadId,
      sessionId: currentThread!.sessionId,
      provider,
    });
    await this.threadManager.updateThread(threadId, {
      contextRecoveryReason: 'process_lost',
    });
  }

  /** Mark the thread failed and notify its owner. */
  private async failStart(
    threadId: string,
    userId: string | undefined,
    error: string,
    promptStored: boolean,
  ): Promise<void> {
    await this.threadManager.updateThread(threadId, {
      status: 'failed',
      completedAt: new Date().toISOString(),
    });
    this.eventRouter.emitWSToUser(threadId, userId, 'agent:error', { error });
    this.eventRouter.emitWSToUser(threadId, userId, 'agent:status', { status: 'failed' });
    // `agent:error` is only live: the turn keeps the reason. With no prompt stored
    // the latest message is the turn before, whose outcome this is not.
    if (promptStored) {
      await this.eventRouter.recordTurnOutcome({ threadId, userId, status: 'failed', error });
    }
  }

  /**
   * Plan the thread's workspace, or throw when it has no cwd so the start fails
   * through `startAgent`'s single failure path: the thread is marked failed AND
   * the caller gets an `Err` (#234). Returning early here used to report the
   * failed start `Ok`.
   */
  private planWorkspaceOrThrow(
    threadId: string,
    thread: RuntimeThreadRecord,
    project: StartProject,
  ): WorkspacePlan {
    const planned = planWorkspace(thread, project);
    if (planned.isOk()) return planned.value;

    const errInfo = planned.error;
    log.error('Failed to resolve thread cwd', {
      namespace: 'scratch-threads',
      threadId,
      kind: errInfo.kind,
      message: errInfo.message,
    });
    throw new Error(errInfo.message);
  }

  /** Get the working directory ready before the agent touches it. */
  private async prepareWorkspace(
    threadId: string,
    thread: RuntimeThreadRecord,
    workspace: WorkspacePlan,
  ): Promise<void> {
    const { cwd } = workspace;
    if (workspace.syncAssetsFrom) {
      syncWorktreeProjectAssets(threadId, workspace.syncAssetsFrom, cwd);
    }

    // Ensure the scratch directory exists on disk before the agent starts.
    if (workspace.ensureLazyCwd) {
      ensureLazyCwd(threadId, thread.userId, cwd);
    }

    if (!workspace.gitSnapshots) return;

    // Rewind is funny-native for every provider: capture a Git snapshot for
    // the latest user message immediately before it can modify the worktree.
    await captureRewindCheckpoint(this.threadManager, threadId, cwd);

    // Baseline for the changed-files summary. Not awaited: the scan runs while
    // the agent spawns, long before its first tool call can edit anything.
    this.state.runDiffBaselines.set(
      threadId,
      getDiffSummary(cwd).match(
        (summary) => summary.files,
        () => null,
      ),
    );
  }

  private emitRunningStatus(
    threadId: string,
    userId: string | undefined,
    provider: AgentProvider,
  ): void {
    const permissionApprovalCapability = resolvePermissionApprovalCapability(provider);
    this.eventRouter.emitWSToUser(threadId, userId, 'agent:status', {
      status: 'running',
      permissionApprovalCapability: permissionApprovalCapability || undefined,
    });
  }

  /** Start a trace span for the entire agent run. */
  private beginRunSpan(
    threadId: string,
    model: AgentModel,
    provider: AgentProvider,
    permissionMode: PermissionMode,
  ): void {
    const runSpan = startSpan('agent.run', {
      attributes: { threadId, model, provider, permissionMode },
    });
    this.runSpans.set(threadId, runSpan);
    setThreadTrace(threadId, { traceId: runSpan.traceId, spanId: runSpan.spanId });
    metric('agents.running', this.runSpans.size, { unit: '1', type: 'gauge' });
    metric('threads.started', 1, { unit: '1', type: 'sum', attributes: { model, provider } });
  }

  /**
   * Delegate the process lifecycle to the orchestrator. A spawn failure throws;
   * the caller's single start-failure path (see `startAgent`) ends the span and
   * marks the thread failed.
   */
  private async launchAgent(
    options: Parameters<AgentOrchestrator['startAgent']>[0],
    thread: RuntimeThreadRecord | undefined,
  ): Promise<void> {
    const { threadId, provider, cwd, model } = options;
    await this.orchestrator.startAgent(options);

    threadEventBus.emit('agent:started', {
      threadId,
      projectId: thread?.projectId ?? '',
      userId: thread?.userId ?? '',
      worktreePath: thread?.worktreePath ?? null,
      cwd,
      model,
      provider,
    });
  }

  // ── The open turn (openspec thread-message-steer) ──────────────

  openTurn(threadId: string): OpenTurn | null {
    const turn = this.isStarting(threadId) ? null : this.orchestrator.liveTurn(threadId);
    return turn && { ...turn, awaitsUser: this.state.awaitsUser(threadId) };
  }

  /**
   * Redirect the open turn with `prompt`. The run goes on: its status, its span
   * and its state are the running turn's, so nothing of a start happens here.
   */
  steerOpenTurn(threadId: string, prompt: string): Promise<Result<void, SteerRefusal>> {
    return this.orchestrator.steerLiveTurn(threadId, prompt);
  }

  checkpointLatestMessage(threadId: string): Promise<void> {
    return captureLatestMessageCheckpoint(this.threadManager, threadId);
  }

  // ── Stop / Cleanup ─────────────────────────────────────────────

  /** Stop the agent of a thread; a failed lookup or stop is an `Err` (#230). */
  stopAgent(threadId: string): ResultAsync<void, DomainError> {
    return ResultAsync.fromPromise(this.stopAgentImpl(threadId), (error) =>
      internal(errorMessage(error, 'Failed to stop agent process')),
    );
  }

  private async stopAgentImpl(threadId: string): Promise<void> {
    const thread = await this.threadManager.getThread(threadId);
    if (thread?.provider === 'external') return;
    // A start still on its way to the orchestrator would spawn its process
    // after this stop found none to kill: tell it to stop and let it settle
    // first. One that handed its process off in the meantime is killed below.
    const starts = [...(this.startsInFlight.get(threadId) ?? [])];
    for (const start of starts) start.stopped = true;
    await Promise.all(starts.map((start) => start.settled));
    // The run being killed is the current one now; a start during the kill
    // begins another, which the `agent:stopped` emitted after it must not end.
    const run = this.state.noteStopping(threadId);
    try {
      await this.orchestrator.stopAgent(threadId);
    } finally {
      this.state.endStopping(threadId, run);
    }
  }

  isAgentRunning(threadId: string): boolean {
    return this.orchestrator.isRunning(threadId);
  }

  /** Whether a start of the thread's agent is preparing, before its process is spawned. */
  isStarting(threadId: string): boolean {
    return (this.startsInFlight.get(threadId)?.size ?? 0) > 0;
  }

  /** The working directories of the agents running or starting. */
  activeCwds(): string[] {
    const starts = [...this.startsInFlight.values()].flatMap((starts) => [...starts]);
    return [...starts.map((start) => start.cwd), ...this.orchestrator.activeCwds()];
  }

  cleanupThreadState(threadId: string): void {
    this.orchestrator.cleanupThread(threadId);
    this.state.cleanupThread(threadId);
    this.eventRouter.clearQueue(threadId);
    this.lastStarts.delete(threadId);
    this.autoModels.forget(threadId);
  }

  /**
   * Runner shutdown: stop every agent and mark its thread `interrupted`, not
   * `failed` — the run was cut short, nothing in it failed.
   */
  async stopAllAgents(): Promise<void> {
    threadEventBus.off('agent:completed', this.forgetFinishedStart);
    threadEventBus.off('agent:turn-ended', this.forgetFinishedStart);
    // A start still on its way must not spawn after the shutdown: it ends at
    // its next checkpoint, and its thread is interrupted like the others.
    // Wait for each to settle: the interruption reads the stored status, and a
    // start's `running` write landing after that read would stay with no process.
    const starting = [...this.startsInFlight.keys()];
    const inFlight = [...this.startsInFlight.values()].flatMap((starts) => [...starts]);
    for (const start of inFlight) start.stopped = true;
    await Promise.all(inFlight.map((start) => start.settled));
    const stopped = await this.orchestrator.stopAll();
    await Promise.allSettled(
      [...new Set([...stopped, ...starting])].map(async (threadId) => {
        this.endRunSpan(threadId, 'error', 'interrupted by runner shutdown');
        await this.eventRouter.interruptForShutdown(threadId).catch((err) => {
          log.warn('Failed to mark thread interrupted on shutdown', {
            namespace: 'agent',
            threadId,
            error: caughtMessage(err),
          });
        });
      }),
    );
    this.eventRouter.destroy();
  }

  extractActiveAgentSnapshot(): ReturnType<typeof this.orchestrator.extractActiveAgentSnapshot> {
    return this.orchestrator.extractActiveAgentSnapshot();
  }

  // ── Helpers ────────────────────────────────────────────────────

  private pickStartEvent(currentStatus: ThreadStatus): ThreadEvent {
    if (currentStatus === 'waiting') return { type: 'RESPOND' };
    if (currentStatus === 'completed') return { type: 'FOLLOW_UP' };
    if (
      currentStatus === 'stopped' ||
      currentStatus === 'failed' ||
      currentStatus === 'interrupted'
    ) {
      return { type: 'RESTART' };
    }
    return { type: 'START' };
  }

  /** Adopt surviving agent processes from a previous --watch restart */
  private adoptSurvivingProcesses(): void {
    const snapshot = globalThis.__funnyActiveAgentSnapshot;
    const legacySurviving = globalThis.__funnyActiveAgents;
    const surviving = snapshot?.agents ?? legacySurviving;
    if (!surviving?.size) return;

    let adopted = 0;
    const markInterrupted: Promise<void>[] = [];
    for (const [threadId, proc] of surviving) {
      if (!proc.exited) {
        this.orchestrator.adoptProcess(threadId, proc, {
          resultReceived: snapshot?.resultReceived.has(threadId),
          lastActivityAt: snapshot?.lastActivityAt.get(threadId),
          lastOptions: snapshot?.lastOptions.get(threadId),
        });
        adopted++;
      } else {
        log.info('Surviving agent already exited, marking thread interrupted', {
          namespace: 'agent',
          threadId,
        });
        markInterrupted.push(
          (async () => {
            const t = await this.threadManager.getThread(threadId);
            if (t && (t.status === 'running' || t.status === 'waiting')) {
              await this.threadManager.updateThread(threadId, {
                status: 'interrupted',
                completedAt: new Date().toISOString(),
              });
            }
          })(),
        );
      }
    }
    if (markInterrupted.length > 0) {
      Promise.allSettled(markInterrupted).catch(() => {});
    }
    if (adopted > 0) {
      log.info(`Adopted ${adopted} surviving agent(s) from previous instance`, {
        namespace: 'agent',
        count: adopted,
      });
    }
    delete globalThis.__funnyActiveAgentSnapshot;
    delete globalThis.__funnyActiveAgents;
  }
}

function errorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message) return cause.message;
  if (isString(cause) && cause) return cause;
  return fallback;
}

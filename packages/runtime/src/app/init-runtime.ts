import {
  deriveGitSyncState,
  getNativeGitStatus,
  getStatusSummary,
  pruneStaleWorktreeSafeDirectories,
} from '@funny/core/git';
import { AUTO_RESUME_MESSAGE_AUTHOR, type AgentModel, type PermissionMode } from '@funny/shared';
import { errorMessage } from '@funny/shared/errors';
import type { Hono } from 'hono';

import { log } from '../lib/logger.js';
import { invalidateGitStatusCacheByProject } from '../routes/git.js';
import { threadHasHoldingJob } from '../services/agent-job-manager.js';
import { isTurnOpen } from '../services/agent-runner-control.js';
import { startAgent } from '../services/agent-runner.js';
import { autoResumeRecoveryReason } from '../services/agent-startup/recover-context.js';
import { rehydrateWatchers } from '../services/git-watcher-service.js';
import { registerAllHandlers } from '../services/handlers/handler-registry.js';
import type { HandlerServiceContext } from '../services/handlers/types.js';
import { activateProviderTools } from '../services/provider-setup.js';
import * as ptyManager from '../services/pty-manager.js';
import { getServices, setServices } from '../services/service-registry.js';
import { shutdownManager } from '../services/shutdown-manager.js';
import * as tm from '../services/thread-manager.js';
import { wsBroker } from '../services/ws-broker.js';
import type { HonoEnv } from '../types/hono-env.js';
import { logClaudeExecutableChanges } from '../utils/claude-executable.js';
import { logProviderStatus } from '../utils/provider-detection.js';
import { handleBrowserSessionMessage } from './browser-session-message-handler.js';
import { reportNativeGitStatus } from './native-git-status.js';
import { handlePtyMessage } from './pty-message-handler.js';

/**
 * Runs every "after the Hono app is built" startup task: create the runner
 * service provider, register handler registry, log provider status,
 * reattach PTY sessions, eagerly load native git, connect to the central
 * server, rehydrate git watchers, and auto-resume crashed threads.
 *
 * Pulled out of app.ts so the bootstrap file doesn't import 11+ services
 * directly.
 */
export async function initRuntime(app: Hono<HonoEnv>): Promise<void> {
  const { createRunnerServiceProvider } = await import('../services/runner-service-provider.js');
  setServices(createRunnerServiceProvider());
  log.info('Runner service provider created', { namespace: 'server' });

  const handlerCtx: HandlerServiceContext = {
    getThread: tm.getThread,
    updateThread: tm.updateThread,
    insertComment: tm.insertComment,
    insertMessage: (data) => tm.insertMessage(data),
    getProject: getServices().projects.getProject,
    emitToUser: (userId, event) => wsBroker.emitToUser(userId, event),
    broadcast: (event) => wsBroker.emit(event),
    startAgent: (
      threadId,
      prompt,
      cwd,
      model,
      permissionMode,
      images,
      disallowedTools,
      allowedTools,
      provider,
      skipMessageInsert,
    ) =>
      startAgent(
        threadId,
        prompt,
        cwd,
        // SAFETY: the queue handler, the only caller, passes the queued
        // message's model and permission mode (or the thread's, or the
        // defaults), which were validated as AgentModel / PermissionMode when
        // the message or thread was created; the handler context types them
        // as plain strings.
        model as AgentModel | undefined,
        // SAFETY: as for the model above, a permission mode stored from a
        // validated request or the PermissionMode default.
        permissionMode as PermissionMode | undefined,
        images,
        disallowedTools,
        allowedTools,
        provider,
        undefined,
        skipMessageInsert,
      ),
    getGitStatusSummary: getStatusSummary,
    deriveGitSyncState,
    invalidateGitStatusCache: invalidateGitStatusCacheByProject,
    saveThreadEvent: getServices().threadEvents.saveThreadEvent,
    dequeueMessage: getServices().messageQueue.dequeue,
    enqueueMessage: getServices().messageQueue.enqueue,
    queueCount: getServices().messageQueue.queueCount,
    peekMessage: getServices().messageQueue.peek,
    hasRunningJob: threadHasHoldingJob,
    isTurnOpen,
    log: (msg) => log.info(msg, { namespace: 'handler' }),
  };
  registerAllHandlers(handlerCtx);

  logClaudeExecutableChanges();
  activateProviderTools();
  await logProviderStatus();
  await ptyManager.reattachSessions();
  reportNativeGitStatus(getNativeGitStatus(), log);

  // A runner killed without a shutdown leaves its startup commands running.
  const { commandProcessLedger } = await import('../services/command-process-ledger.js');
  await commandProcessLedger.sweepOrphans().match(
    () => undefined,
    (error) =>
      log.warn('Could not stop commands left by a previous runner', {
        namespace: 'command-ledger',
        error: error.message,
      }),
  );

  // Older runners left one safe.directory entry per worktree in ~/.gitconfig.
  void pruneStaleWorktreeSafeDirectories().match(
    (removed) => {
      if (removed > 0) {
        log.info('Pruned stale worktree safe.directory entries', { namespace: 'git', removed });
      }
    },
    (error) =>
      log.warn('Could not prune stale safe.directory entries', {
        namespace: 'git',
        error: error.message,
      }),
  );

  // No RUNNER_AUTH_SECRET is NOT a fatal error: a runner with no credentials
  // (no secret, no invite token, no persisted creds) enrolls via the device-link
  // flow inside initTeamMode → maybeEnroll, which obtains the secret on approval.
  // resumeSession also restores a persisted secret. So we proceed unconditionally
  // and let team-client decide how to authenticate.
  // A sandbox the server dials into: its server origin is the relay (reverse-link).
  const { startReverseLinkRelayFromEnv } = await import('../services/reverse-link-relay.js');
  startReverseLinkRelayFromEnv();

  const { initTeamMode, setBrowserWSHandler, setLocalApp } =
    await import('../services/team-client.js');
  setLocalApp(app);
  setBrowserWSHandler((userId, data, respond) => {
    // SAFETY: widens the transport's typed terminal command to any `type`
    // string and any payload: the server's frame is not checked against the
    // `pty:*` union here, and each branch below reads only the fields of the
    // command its `type` names, as the handlers did before.
    const parsed = data as { type: string; data: any };
    if (!parsed?.type) return;
    if (parsed.type.startsWith('browser-session:')) {
      handleBrowserSessionMessage(parsed.type, parsed.data, userId);
      return;
    }
    handlePtyMessage(parsed.type, parsed.data, userId, (msg) => respond(msg));
  });
  await initTeamMode(process.env.TEAM_SERVER_URL!);

  rehydrateWatchers().catch((err) => {
    log.error('Failed to rehydrate git watchers', {
      namespace: 'server',
      error: errorMessage(err),
    });
  });

  // Start the agent-watcher scanner (deferred-wake "snooze"). Pending rows in
  // the server DB are picked up on the next heartbeat — no in-memory rehydrate.
  const { startAgentWatchers } = await import('../services/agent-watcher-manager.js');
  startAgentWatchers();

  // Start the agent-job scanner (detached background processes). Running jobs
  // are re-derived from their exitfile/pid on the next scan — restart-robust.
  const { startAgentJobs } = await import('../services/agent-job-manager.js');
  startAgentJobs();

  // Android devices reserved by threads, and the line for an emulator: kept in a
  // file, compared here with what still runs (openspec `device-emulator-queue`).
  const { startDeviceLeases } =
    await import('../services/device-automation/device-lease-runtime.js');
  startDeviceLeases().catch((err) => {
    log.error('Failed to resume the device reservations', {
      namespace: 'server',
      error: errorMessage(err),
    });
  });

  // End check runs whose owner process died (a restart, a reboot, a killed job):
  // their progress file would say `running` forever and every card that shows
  // one re-reads it every second.
  const { startOrphanRunSweeper } = await import('../services/checks/orphan-sweeper.js');
  startOrphanRunSweeper();
  // Machine-wide retention of agents' captures (storage-cleanup).
  const { startCaptureRetention } = await import('../services/capture-retention.js');
  startCaptureRetention();
  // runner.memory.* gauges to Abbacchio; releases idle native git repositories.
  const { startMemoryMonitor } = await import('../services/memory-monitor.js');
  startMemoryMonitor();
  // process.event_loop.lag: the moments the runner answered nobody.
  const { startEventLoopLagMonitor } = await import('@funny/shared/lib/event-loop-lag');
  const { metric } = await import('../lib/telemetry.js');
  const lagMonitor = startEventLoopLagMonitor(metric);
  shutdownManager.register('event-loop-lag', () => lagMonitor.stop());

  autoResumeStaleThreads().catch((err) => {
    log.error('Failed to auto-resume stale threads', {
      namespace: 'server',
      error: errorMessage(err),
    });
  });
}

/** The prompt the runner sends to resume a thread its restart interrupted. */
const AUTO_RESUME_PROMPT = 'continue';

/**
 * On startup, find threads that were running when the runtime crashed,
 * mark them as interrupted, and automatically resume each one.
 */
async function autoResumeStaleThreads(): Promise<void> {
  const { remoteMarkAndListStaleThreads } =
    await import('../services/remote-thread-data-client.js');
  const staleThreads = await remoteMarkAndListStaleThreads();
  if (staleThreads.length === 0) return;

  log.info(`Auto-resuming ${staleThreads.length} interrupted thread(s)`, {
    namespace: 'server',
    count: staleThreads.length,
    threadIds: staleThreads.map((t: any) => t.id),
  });

  for (const thread of staleThreads) {
    try {
      let cwd = thread.worktreePath;
      if (!cwd) {
        const pathResult = await getServices().projects.resolveProjectPath(
          thread.projectId,
          thread.userId,
        );
        if (pathResult.isErr()) {
          log.warn('Cannot auto-resume thread — failed to resolve project path', {
            namespace: 'server',
            threadId: thread.id,
            error: pathResult.error.message,
          });
          continue;
        }
        cwd = pathResult.value;
      }

      // Interrupted before its agent saved a session: rebuild the context, or
      // the agent would receive only `continue` and not the user's request.
      const recoveryReason = autoResumeRecoveryReason(thread);
      if (recoveryReason) {
        await tm.updateThread(thread.id, { contextRecoveryReason: recoveryReason });
      }

      // This prompt is the runner's, not the user's: it is marked so the UI
      // shows a resume divider instead of a user card. The interrupted-resume
      // system note tells the agent what happened.
      await tm.insertMessage({
        threadId: thread.id,
        role: 'user',
        content: AUTO_RESUME_PROMPT,
        model: thread.model,
        permissionMode: thread.permissionMode,
        author: AUTO_RESUME_MESSAGE_AUTHOR,
      });
      const resumed = await startAgent(
        thread.id,
        AUTO_RESUME_PROMPT,
        cwd,
        thread.model,
        thread.permissionMode,
        undefined,
        undefined,
        undefined,
        thread.provider,
        undefined,
        true, // skipMessageInsert: the marked message above is the turn's prompt
      );
      if (resumed.isErr()) throw new Error(resumed.error.message);

      log.info('Auto-resumed thread', {
        namespace: 'server',
        threadId: thread.id,
        model: thread.model,
        provider: thread.provider,
      });
    } catch (err) {
      log.error('Failed to auto-resume thread', {
        namespace: 'server',
        threadId: thread.id,
        error: errorMessage(err),
      });
    }
  }
}

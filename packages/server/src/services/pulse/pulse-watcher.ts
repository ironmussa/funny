/**
 * @domain subdomain: Pulse
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * Watches Threads, Issue Factory, Automations, and Workflow approvals for
 * meaningful signals, maintains each user's live `pulse_index`, coalesces
 * bursts via `pulse_pending_events`, and wakes the user's Pulse thread using
 * `deliverClaimedWake` + `postServerWake` with a hard read-only tool override.
 */
import type {
  PulseCounts,
  PulseEventPayload,
  PulseItemMeta,
  PulseItemStatus,
} from '@funny/shared/contracts/pulse';
import {
  PULSE_DEFAULT_MODEL,
  PULSE_DEFAULT_PROVIDER,
  PULSE_SESSION_ROTATE_TURNS,
  PULSE_WAKE_DISALLOWED_TOOLS,
} from '@funny/shared/contracts/pulse';
import { threadDisplayTitle } from '@funny/shared/thread-title';
import { desc, eq } from 'drizzle-orm';
import { ResultAsync } from 'neverthrow';

import { db, dbAll, dbGet, dbRun } from '../../db/index.js';
import { factoryRuns, factorySettings, messages, projects, threads } from '../../db/schema.js';
import { log } from '../../lib/logger.js';
import type { FactoryChangeNotice } from '../factory/notices/index.js';
import type { BrowserEvent } from '../runner-ports.js';
import type { RunnerPorts } from '../runner-thread-launcher.js';
import { startThreadOnRunner } from '../runner-thread-launcher.js';
import { deliverClaimedWake, postServerWake } from '../server-wakes.js';
import { backfillPulseIndex, loadLatestThreadSnippet } from './pulse-backfill.js';
import {
  claimDuePulseBatch,
  enqueuePulseEvent,
  formatPulseIndexBlock,
  getPulseCounts,
  getPulseSettings,
  listPulseIndex,
  markPulseEventsDelivered,
  type PulsePendingEventRow,
  releasePulseEventsClaim,
  resolvePulseIndexItem,
  upsertPulseIndexItem,
  upsertPulseSettings,
} from './pulse-store.js';

export interface PulseWatcherDeps {
  ports: RunnerPorts;
  browserEvents?: { toUser(userId: string, event: BrowserEvent): void };
  mayStartWork: (userId: string) => Promise<boolean>;
  flushIntervalMs?: number;
  sendWake?: typeof postServerWake;
}

const FACTORY_ACTIVE_STATES = new Set([
  'awaiting_approval',
  'waiting_approval',
  'parked',
  'blocked',
  'needs_info',
  'failed',
  'completed',
  'merged',
]);

const FACTORY_RESOLVING_STATES = new Set(['running', 'queued', 'cancelled', 'dropped']);
const THREAD_RESOLVING_STATUSES = new Set(['running', 'pending', 'stopped']);
const WATCHED_FACTORY_NOTICE_KINDS = new Set(['run', 'approval', 'finding']);

function isIgnoredPulseThread(row: { source: string; stage: string }): boolean {
  return row.source === 'pulse' || row.source === 'automation' || row.stage === 'archived';
}

async function loadFactoryNoticeContext(runId: string): Promise<{
  run: typeof factoryRuns.$inferSelect;
  factory: typeof factorySettings.$inferSelect;
} | null> {
  const run = await dbGet<typeof factoryRuns.$inferSelect>(
    db.select().from(factoryRuns).where(eq(factoryRuns.id, runId)).limit(1),
  );
  if (!run) return null;
  const factory = await dbGet<typeof factorySettings.$inferSelect>(
    db.select().from(factorySettings).where(eq(factorySettings.id, run.factoryId)).limit(1),
  );
  if (!factory?.userId) return null;
  return { run, factory };
}

function describeFactoryNotice(
  run: typeof factoryRuns.$inferSelect,
  kind: FactoryChangeNotice['kind'],
): { title: string; status: PulseItemStatus; summary: string } | null {
  const mapped = mapFactoryStateToPulse(run.state);
  if (kind === 'run' && (!mapped || !FACTORY_ACTIVE_STATES.has(run.state))) return null;
  const issueLabel = run.issueNumber > 0 ? `#${run.issueNumber}` : 'Factory run';
  const title = run.issueTitle ? `${issueLabel} ${run.issueTitle}` : issueLabel;
  if (kind === 'approval') {
    return { title, status: 'waiting', summary: 'Waiting for factory approval' };
  }
  if (kind === 'finding') {
    return {
      title,
      status: mapped?.status ?? 'waiting',
      summary: 'New finding reported on factory run',
    };
  }
  return {
    title,
    status: mapped?.status ?? 'waiting',
    summary: run.failureReason ?? mapped?.label ?? `Factory state: ${run.state}`,
  };
}

function mapFactoryStateToPulse(state: string): { status: PulseItemStatus; label: string } | null {
  switch (state) {
    case 'awaiting_approval':
    case 'waiting_approval':
      return { status: 'waiting', label: 'Awaiting approval' };
    case 'parked':
    case 'blocked':
    case 'needs_info':
      return { status: 'blocked', label: `Factory run ${state.replace('_', ' ')}` };
    case 'failed':
      return { status: 'failed', label: 'Factory run failed' };
    case 'completed':
    case 'merged':
      return { status: 'completed_unread', label: `Factory run ${state}` };
    default:
      return null;
  }
}

function summarizeThreadStatus(
  status: string,
  waitingReason: string | null | undefined,
): { pulseStatus: PulseItemStatus; summary: string } | null {
  if (status === 'waiting') {
    const reason = waitingReason ? `Waiting (${waitingReason})` : 'Waiting for your input';
    return { pulseStatus: 'waiting', summary: reason };
  }
  if (status === 'completed') {
    return { pulseStatus: 'completed_unread', summary: 'Finished its latest turn' };
  }
  if (status === 'failed') {
    return { pulseStatus: 'failed', summary: 'Ended with an error' };
  }
  return null;
}

async function resolveProjectName(projectId: string | null | undefined): Promise<string | null> {
  if (!projectId) return null;
  const row = await dbGet<{ name: string }>(
    db.select({ name: projects.name }).from(projects).where(eq(projects.id, projectId)).limit(1),
  );
  return row?.name ?? null;
}

function dedupeWakeEvents(events: PulsePendingEventRow[]): PulsePendingEventRow[] {
  const latestByEntity = new Map<string, PulsePendingEventRow>();
  for (const ev of events) {
    latestByEntity.set(`${ev.entityType}:${ev.entityId}`, ev);
  }
  return [...latestByEntity.values()];
}

function buildWakeMessage(events: PulsePendingEventRow[], indexBlock: string): string {
  const lines = dedupeWakeEvents(events).map((ev) => {
    const title = ev.payload.title || ev.entityId;
    const summary = ev.payload.summary || ev.eventKind;
    const deepLink = ev.payload.deepLink;
    const project = ev.payload.projectName ? `[${ev.payload.projectName}] ` : '';
    return `- (${ev.entityType} | ${ev.eventKind}) ${project}${title}: ${summary}${deepLink ? ` (${deepLink})` : ''}`;
  });
  return [
    'New events since your last Pulse update:',
    ...lines,
    '',
    indexBlock,
    '',
    'Write a concise, well-organized proactive update for the user grouping urgent decisions first, then completed items. Include clickable markdown links using the provided deepLink paths. Do NOT execute any write or mutating actions.',
  ].join('\n');
}

async function drainPulseWakeBatches(deps: PulseWatcherDeps): Promise<void> {
  const sendWake = deps.sendWake ?? postServerWake;
  for (let i = 0; i < 10; i++) {
    const outcome = await deliverClaimedWake({
      claim: () => ResultAsync.fromSafePromise(claimDuePulseBatch()),
      send: async (batch) => {
        const ids = batch.events.map((e) => e.id);
        const allowed = await deps.mayStartWork(batch.userId);
        const settings = await getPulseSettings(batch.userId);
        if (!allowed || !settings.threadId || settings.paused) {
          await markPulseEventsDelivered(ids);
          return (await import('neverthrow')).ok(undefined);
        }
        const contextBlock = await preparePulseTurnContext(batch.userId, settings.threadId);
        const content = buildWakeMessage(batch.events, contextBlock);
        const sent = await sendWake(deps.ports, {
          userId: batch.userId,
          threadId: settings.threadId,
          content,
          source: 'pulse',
          disallowedTools: PULSE_WAKE_DISALLOWED_TOOLS,
        });
        if (sent.isOk()) await markPulseEventsDelivered(ids);
        return sent;
      },
      putBack: (batch) =>
        ResultAsync.fromSafePromise(releasePulseEventsClaim(batch.events.map((e) => e.id))),
    });
    if (outcome.kind === 'lost') break;
  }
}

export async function preparePulseTurnContext(userId: string, threadId: string): Promise<string> {
  const [settings, activeItems] = await Promise.all([
    getPulseSettings(userId),
    listPulseIndex(userId, { includeResolved: false, limit: 40 }),
  ]);
  const shouldRotate = settings.sessionTurnCount >= PULSE_SESSION_ROTATE_TURNS;
  let rotationContext = '';
  if (shouldRotate) {
    await dbRun(db.update(threads).set({ sessionId: null }).where(eq(threads.id, threadId)));
    const recent = await dbAll<{ role: string; content: string }>(
      db
        .select({ role: messages.role, content: messages.content })
        .from(messages)
        .where(eq(messages.threadId, threadId))
        .orderBy(desc(messages.timestamp))
        .limit(10),
    );
    if (recent.length > 0) {
      const transcript = recent
        .reverse()
        .map((m) => `${m.role}: ${m.content.slice(0, 400)}`)
        .join('\n');
      rotationContext = `[RECENT PULSE HISTORY]\n${transcript}\n[/RECENT PULSE HISTORY]\n\n`;
    }
  }
  await upsertPulseSettings(userId, {
    sessionTurnCount: shouldRotate ? 1 : settings.sessionTurnCount + 1,
  });
  return `${rotationContext}${formatPulseIndexBlock(activeItems)}`;
}

export async function getOrCreatePulseThread(
  userId: string,
  ports: RunnerPorts,
): Promise<{ threadId: string | null; error?: string }> {
  const settings = await getPulseSettings(userId);
  if (settings.threadId) {
    const existing = await dbGet<{ id: string; stage: string }>(
      db
        .select({ id: threads.id, stage: threads.stage })
        .from(threads)
        .where(eq(threads.id, settings.threadId))
        .limit(1),
    );
    if (existing && existing.stage !== 'archived') {
      return { threadId: existing.id };
    }
  }

  const started = await startThreadOnRunner(
    {
      userId,
      intent: 'idle',
      body: {
        title: 'Pulse',
        mode: 'local',
        isScratch: true,
        provider: PULSE_DEFAULT_PROVIDER,
        model: PULSE_DEFAULT_MODEL,
        source: 'pulse',
        permissionMode: 'autoEdit',
      },
    },
    ports,
  );
  if (started.isErr()) {
    log.warn('Failed to create Pulse thread on runner', {
      namespace: 'pulse',
      userId,
      error: started.error.message,
    });
    return { threadId: null, error: started.error.message };
  }
  const threadId = started.value.threadId ?? null;
  if (threadId) {
    await upsertPulseSettings(userId, { threadId, sessionTurnCount: 0 });
    await backfillPulseIndex(userId).catch((err) => {
      log.warn('Initial Pulse index backfill failed', {
        namespace: 'pulse',
        userId,
        error: String(err),
      });
    });
  }
  return { threadId };
}

async function emitPulseCounts(deps: PulseWatcherDeps, userId: string): Promise<PulseCounts> {
  const counts = await getPulseCounts(userId);
  const settings = await getPulseSettings(userId);
  deps.browserEvents?.toUser(userId, {
    type: 'pulse:updated',
    threadId: settings.threadId ?? 'pulse',
    data: counts,
  });
  return counts;
}

async function maybeEnqueuePulseWake(input: {
  userId: string;
  entityType: 'thread' | 'factory_run' | 'automation_run' | 'workflow_approval';
  entityId: string;
  eventKind: string;
  payload: PulseEventPayload;
}): Promise<void> {
  const settings = await getPulseSettings(input.userId);
  if (!settings.threadId || settings.paused) return;
  await enqueuePulseEvent(input);
}

export function createPulseWatcher(deps: PulseWatcherDeps) {
  let timer: ReturnType<typeof setInterval> | null = null;
  let flushing = false;
  const emitCounts = (userId: string) => emitPulseCounts(deps, userId);
  const maybeEnqueueWake = maybeEnqueuePulseWake;

  const onThreadStatus = async (threadId: string, toStatus: string): Promise<void> => {
    try {
      const row = await dbGet<typeof threads.$inferSelect>(
        db.select().from(threads).where(eq(threads.id, threadId)).limit(1),
      );
      if (!row?.userId || isIgnoredPulseThread(row)) return;

      if (THREAD_RESOLVING_STATUSES.has(toStatus)) {
        if (await resolvePulseIndexItem(row.userId, 'thread', row.id)) {
          await emitCounts(row.userId);
        }
        return;
      }

      const mapped = summarizeThreadStatus(toStatus, null);
      if (!mapped) return;

      const [projectName, snippet] = await Promise.all([
        resolveProjectName(row.projectId),
        loadLatestThreadSnippet(row.id),
      ]);
      const title = threadDisplayTitle(row.title) || 'Untitled thread';
      const summary = snippet ?? mapped.summary;
      const deepLink = row.projectId
        ? `/projects/${row.projectId}/threads/${row.id}`
        : `/scratch/${row.id}`;

      await upsertPulseIndexItem(row.userId, {
        entityType: 'thread',
        entityId: row.id,
        projectId: row.projectId ?? null,
        projectName,
        title,
        status: mapped.pulseStatus,
        summary,
        deepLink,
        meta: { threadStatus: toStatus },
      });
      await emitCounts(row.userId);
      await maybeEnqueueWake({
        userId: row.userId,
        entityType: 'thread',
        entityId: row.id,
        eventKind: `thread_${toStatus}`,
        payload: { title, summary, deepLink, projectName },
      });
    } catch (error) {
      log.warn('Pulse thread status hook failed', {
        namespace: 'pulse',
        threadId,
        error: String(error),
      });
    }
  };

  const onFactoryNotice = async (notice: FactoryChangeNotice): Promise<void> => {
    if (!notice.runId || !WATCHED_FACTORY_NOTICE_KINDS.has(notice.kind)) return;
    try {
      const loaded = await loadFactoryNoticeContext(notice.runId);
      if (!loaded) return;
      const { run, factory } = loaded;

      if (FACTORY_RESOLVING_STATES.has(run.state) && notice.kind === 'run') {
        if (await resolvePulseIndexItem(factory.userId, 'factory_run', run.id)) {
          await emitCounts(factory.userId);
        }
        return;
      }

      const described = describeFactoryNotice(run, notice.kind);
      if (!described) return;

      const projectName = await resolveProjectName(factory.projectId);
      const deepLink = `/factory?projects=${encodeURIComponent(factory.projectId)}`;

      await upsertPulseIndexItem(factory.userId, {
        entityType: 'factory_run',
        entityId: run.id,
        projectId: factory.projectId,
        projectName,
        title: described.title,
        status: described.status,
        summary: described.summary,
        deepLink,
        meta: {
          factoryId: factory.id,
          issueNumber: run.issueNumber,
          state: run.state,
          prUrl: run.prUrl ?? null,
        },
      });
      await emitCounts(factory.userId);
      await maybeEnqueueWake({
        userId: factory.userId,
        entityType: 'factory_run',
        entityId: run.id,
        eventKind: `factory_${notice.kind}_${run.state}`,
        payload: {
          title: described.title,
          summary: described.summary,
          deepLink,
          projectName,
          prUrl: run.prUrl ?? null,
        },
      });
    } catch (error) {
      log.warn('Pulse factory hook failed', {
        namespace: 'pulse',
        runId: notice.runId,
        error: String(error),
      });
    }
  };

  const onAutomationEvent = async (input: {
    userId: string;
    runId: string;
    projectId: string;
    title: string;
    status: PulseItemStatus;
    summary: string;
    meta?: PulseItemMeta;
  }): Promise<void> => {
    try {
      const projectName = await resolveProjectName(input.projectId);
      const deepLink = `/inbox/automations?projects=${encodeURIComponent(input.projectId)}`;
      await upsertPulseIndexItem(input.userId, {
        entityType: 'automation_run',
        entityId: input.runId,
        projectId: input.projectId,
        projectName,
        title: input.title,
        status: input.status,
        summary: input.summary,
        deepLink,
        meta: input.meta ?? null,
      });
      await emitCounts(input.userId);
      await maybeEnqueueWake({
        userId: input.userId,
        entityType: 'automation_run',
        entityId: input.runId,
        eventKind: `automation_${input.status}`,
        payload: { title: input.title, summary: input.summary, deepLink, projectName },
      });
    } catch (error) {
      log.warn('Pulse automation hook failed', {
        namespace: 'pulse',
        runId: input.runId,
        error: String(error),
      });
    }
  };

  const onWorkflowApproval = async (input: {
    userId: string;
    approvalId: string;
    projectId: string | null;
    threadId: string | null;
    title: string;
    message: string;
    resolved?: boolean;
  }): Promise<void> => {
    try {
      if (input.resolved) {
        const resolved = await resolvePulseIndexItem(
          input.userId,
          'workflow_approval',
          input.approvalId,
        );
        if (resolved) await emitCounts(input.userId);
        return;
      }
      const projectName = await resolveProjectName(input.projectId);
      const deepLink =
        input.projectId && input.threadId
          ? `/projects/${input.projectId}/threads/${input.threadId}`
          : '/workflows';
      await upsertPulseIndexItem(input.userId, {
        entityType: 'workflow_approval',
        entityId: input.approvalId,
        projectId: input.projectId,
        projectName,
        title: input.title,
        status: 'waiting',
        summary: input.message.slice(0, 200),
        deepLink,
        meta: { threadId: input.threadId },
      });
      await emitCounts(input.userId);
      await maybeEnqueueWake({
        userId: input.userId,
        entityType: 'workflow_approval',
        entityId: input.approvalId,
        eventKind: 'workflow_approval_pending',
        payload: {
          title: input.title,
          summary: input.message.slice(0, 200),
          deepLink,
          projectName,
        },
      });
    } catch (error) {
      log.warn('Pulse workflow approval hook failed', {
        namespace: 'pulse',
        approvalId: input.approvalId,
        error: String(error),
      });
    }
  };

  const flushDueWakes = async (): Promise<void> => {
    if (flushing) return;
    flushing = true;
    try {
      await drainPulseWakeBatches(deps);
    } finally {
      flushing = false;
    }
  };

  const stop = (): void => {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  };

  const start = (): (() => void) => {
    if (!timer) {
      timer = setInterval(() => void flushDueWakes(), deps.flushIntervalMs ?? 5_000);
      timer.unref();
    }
    return stop;
  };

  return {
    onThreadStatus,
    onFactoryNotice,
    onAutomationEvent,
    onWorkflowApproval,
    flushDueWakes,
    start,
    stop,
  };
}

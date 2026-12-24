/**
 * Automation run completion. Called when a runner persists a terminal status
 * for a thread (`data-message-handlers.ts` → `notifyTerminalStatusPersisted`) — the
 * durable "thread finished" signal — so runs complete without polling and
 * without the owner having a browser open.
 *
 * @domain subdomain: Automation
 * @domain type: app-service
 * @domain layer: application
 */

import { OPEN_AUTOMATION_RUN_STATES } from '@funny/shared/automation-run-machine';
import { and, desc, eq, inArray, isNotNull, notInArray } from 'drizzle-orm';

import { db, dbAll, dbGet, dbRun } from '../db/index.js';
import * as schema from '../db/schema.js';
import { log } from '../lib/logger.js';
import { markFindingsHandled } from './automation-findings-store.js';
import * as automationRepo from './automation-repository.js';
import { relayToUser } from './browser-events.js';

const SUMMARY_MAX_CHARS = 500;

/**
 * End a run, once: the first end wins, and only it is announced to the owner.
 * A completed run whose agent ran has findings to review and has handled the
 * ones it was given; one that ended after its check has none, and does not
 * wait for review.
 */
export async function endRun(
  automation: { id: string; userId: string },
  run: { id: string; threadId: string | null },
  status: 'completed' | 'failed',
  end: { summary: string; at?: Date },
): Promise<boolean> {
  const hasFindings = status === 'completed' && run.threadId !== null;
  const summary = end.summary.slice(0, SUMMARY_MAX_CHARS);
  const completedAt = (end.at ?? new Date()).toISOString();
  const quiet = status === 'completed' && !hasFindings;
  const ended = await automationRepo.transitionRun(run.id, status, {
    hasFindings: hasFindings ? 1 : 0,
    summary,
    completedAt,
    ...(quiet ? { triageStatus: 'reviewed' } : null),
  });
  if (!ended) return false;
  if (hasFindings) await markFindingsHandled(automation.id, run.id, completedAt);
  relayToUser(automation.userId, {
    type: 'automation:run_completed',
    threadId: run.threadId ?? '',
    data: { automationId: automation.id, runId: run.id, status, hasFindings, summary },
  });
  return true;
}

/**
 * Complete the automation run attached to `threadId`, if any. Idempotent: only
 * a run still `running` is updated; any other thread is ignored.
 */
export async function onAutomationThreadTerminal(threadId: string, status: string): Promise<void> {
  const run = await automationRepo.getRunByThreadId(threadId);
  if (!run || run.status !== 'running') return;
  const automation = await automationRepo.getAutomation(run.automationId);
  if (!automation) return;

  const summary = (await lastAssistantReply(threadId)) ?? 'No summary available';
  const ended = await endRun(
    automation,
    { id: run.id, threadId },
    status === 'completed' ? 'completed' : 'failed',
    { summary },
  );
  // Ended meanwhile (the stale sweep, or a second terminal event): that
  // outcome stands and its notification has already been sent.
  if (!ended) return;

  await archiveRunsBeyondHistory(automation.id, automation.maxRunHistory);
}

const TERMINAL_THREAD_STATUSES = new Set(['completed', 'failed', 'stopped', 'interrupted']);

/**
 * Complete the run now if its thread already ended. The runner can persist
 * the thread's terminal status (a different stream from the launch's answer)
 * before the run row exists; that one terminal event then finds no run, so
 * the scheduler calls this right after it inserts the row.
 */
export async function completeRunIfThreadEnded(threadId: string): Promise<void> {
  const thread = await dbGet<{ status: string }>(
    db
      .select({ status: schema.threads.status })
      .from(schema.threads)
      .where(eq(schema.threads.id, threadId)),
  );
  if (thread && TERMINAL_THREAD_STATUSES.has(thread.status)) {
    await onAutomationThreadTerminal(threadId, thread.status);
  }
}

async function lastAssistantReply(threadId: string): Promise<string | null> {
  const row = await dbGet<{ content: string }>(
    db
      .select({ content: schema.messages.content })
      .from(schema.messages)
      .where(and(eq(schema.messages.threadId, threadId), eq(schema.messages.role, 'assistant')))
      .orderBy(desc(schema.messages.timestamp))
      .limit(1),
  );
  return row?.content ? row.content.slice(0, SUMMARY_MAX_CHARS) : null;
}

/** Archive the threads of finished runs older than the newest `maxRunHistory`. */
async function archiveRunsBeyondHistory(automationId: string, maxRunHistory: number) {
  const finished = await dbAll<{ threadId: string | null }>(
    db
      .select({ threadId: schema.automationRuns.threadId })
      .from(schema.automationRuns)
      .where(
        and(
          eq(schema.automationRuns.automationId, automationId),
          isNotNull(schema.automationRuns.threadId),
          notInArray(schema.automationRuns.status, [...OPEN_AUTOMATION_RUN_STATES]),
        ),
      )
      .orderBy(desc(schema.automationRuns.startedAt)),
  );
  const old = finished.slice(Math.max(0, maxRunHistory)).flatMap((r) => r.threadId ?? []);
  if (old.length === 0) return;
  await dbRun(
    db
      .update(schema.threads)
      .set({ archived: 1, updatedAt: new Date().toISOString() })
      .where(and(inArray(schema.threads.id, old), eq(schema.threads.archived, 0))),
  );
  log.info('Archived automation runs beyond history limit', {
    namespace: 'automation',
    automationId,
    count: old.length,
  });
}

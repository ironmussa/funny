/**
 * @domain subdomain: Pulse
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * Initial cold-start backfill for `pulse_index` and shared snippet helpers so
 * opening `/pulse` for the first time reflects already-pending work across
 * Threads, Issue Factory, Automations, and Workflow approvals.
 */
import type { PulseItemStatus } from '@funny/shared/contracts/pulse';
import { threadDisplayTitle } from '@funny/shared/thread-title';
import { and, desc, eq, inArray, ne } from 'drizzle-orm';

import { db, dbAll, dbGet } from '../../db/index.js';
import {
  automationRuns,
  automations,
  factoryRuns,
  factorySettings,
  messages,
  projects,
  threads,
  workflowRunApprovals,
  workflowRuns,
} from '../../db/schema.js';
import { upsertPulseIndexItem } from './pulse-store.js';

const SNIPPET_MAX_LEN = 160;
const BACKFILL_LIMIT = 25;

const BACKFILL_FACTORY_STATES = [
  'awaiting_approval',
  'waiting_approval',
  'parked',
  'blocked',
  'needs_info',
  'failed',
];

function compactSnippet(raw: string): string {
  const singleLine = raw.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= SNIPPET_MAX_LEN) return singleLine;
  return `${singleLine.slice(0, SNIPPET_MAX_LEN - 1)}…`;
}

/** Reads a short snippet from the thread's latest assistant message, or null when absent. */
export async function loadLatestThreadSnippet(threadId: string): Promise<string | null> {
  const row = await dbGet<{ content: string }>(
    db
      .select({ content: messages.content })
      .from(messages)
      .where(and(eq(messages.threadId, threadId), eq(messages.role, 'assistant')))
      .orderBy(desc(messages.timestamp))
      .limit(1),
  );
  if (!row?.content) return null;
  const snippet = compactSnippet(row.content);
  return snippet.length > 0 ? snippet : null;
}

async function loadProjectNameMap(
  projectIds: (string | null | undefined)[],
): Promise<Map<string, string>> {
  const unique = [...new Set(projectIds.filter((id): id is string => Boolean(id)))];
  if (unique.length === 0) return new Map();
  const rows = await dbAll<{ id: string; name: string }>(
    db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(inArray(projects.id, unique)),
  );
  return new Map(rows.map((r) => [r.id, r.name]));
}

interface FactoryBackfillStatus {
  status: PulseItemStatus;
  label: string;
}

function factoryBackfillStatus(state: string): FactoryBackfillStatus {
  if (state === 'awaiting_approval' || state === 'waiting_approval') {
    return { status: 'waiting', label: 'Awaiting approval' };
  }
  if (state === 'failed') {
    return { status: 'failed', label: 'Factory run failed' };
  }
  return { status: 'blocked', label: `Factory run ${state.replace('_', ' ')}` };
}

async function backfillThreads(userId: string): Promise<number> {
  const rows = await dbAll<typeof threads.$inferSelect>(
    db
      .select()
      .from(threads)
      .where(
        and(
          eq(threads.userId, userId),
          eq(threads.archived, 0),
          ne(threads.stage, 'archived'),
          ne(threads.source, 'pulse'),
          ne(threads.source, 'automation'),
          inArray(threads.status, ['waiting', 'failed']),
        ),
      )
      .orderBy(desc(threads.updatedAt))
      .limit(BACKFILL_LIMIT),
  );
  const projectNames = await loadProjectNameMap(rows.map((r) => r.projectId));
  for (const row of rows) {
    const snippet = await loadLatestThreadSnippet(row.id);
    const status: PulseItemStatus = row.status === 'failed' ? 'failed' : 'waiting';
    const fallback = status === 'failed' ? 'Ended with an error' : 'Waiting for your input';
    await upsertPulseIndexItem(userId, {
      entityType: 'thread',
      entityId: row.id,
      projectId: row.projectId ?? null,
      projectName: row.projectId ? (projectNames.get(row.projectId) ?? null) : null,
      title: threadDisplayTitle(row.title) || 'Untitled thread',
      status,
      summary: snippet ?? fallback,
      deepLink: row.projectId
        ? `/projects/${row.projectId}/threads/${row.id}`
        : `/scratch/${row.id}`,
      meta: { threadStatus: row.status },
    });
  }
  return rows.length;
}

async function backfillFactoryRuns(userId: string): Promise<number> {
  const factories = await dbAll<{ id: string; projectId: string }>(
    db
      .select({ id: factorySettings.id, projectId: factorySettings.projectId })
      .from(factorySettings)
      .where(eq(factorySettings.userId, userId)),
  );
  if (factories.length === 0) return 0;
  const factoryById = new Map(factories.map((f) => [f.id, f]));
  const runs = await dbAll<typeof factoryRuns.$inferSelect>(
    db
      .select()
      .from(factoryRuns)
      .where(
        and(
          inArray(
            factoryRuns.factoryId,
            factories.map((f) => f.id),
          ),
          inArray(factoryRuns.state, BACKFILL_FACTORY_STATES),
        ),
      )
      .orderBy(desc(factoryRuns.startedAt))
      .limit(BACKFILL_LIMIT),
  );
  const projectNames = await loadProjectNameMap(factories.map((f) => f.projectId));
  for (const run of runs) {
    const factory = factoryById.get(run.factoryId);
    if (!factory) continue;
    const mapped = factoryBackfillStatus(run.state);
    const issueLabel = run.issueNumber > 0 ? `#${run.issueNumber}` : 'Factory run';
    const title = run.issueTitle ? `${issueLabel} ${run.issueTitle}` : issueLabel;
    await upsertPulseIndexItem(userId, {
      entityType: 'factory_run',
      entityId: run.id,
      projectId: factory.projectId,
      projectName: projectNames.get(factory.projectId) ?? null,
      title,
      status: mapped.status,
      summary: run.failureReason ?? mapped.label,
      deepLink: `/factory?projects=${encodeURIComponent(factory.projectId)}`,
      meta: {
        factoryId: factory.id,
        issueNumber: run.issueNumber,
        state: run.state,
        prUrl: run.prUrl ?? null,
      },
    });
  }
  return runs.length;
}

async function backfillAutomations(userId: string): Promise<number> {
  const userAutomations = await dbAll<{ id: string; projectId: string; name: string }>(
    db
      .select({ id: automations.id, projectId: automations.projectId, name: automations.name })
      .from(automations)
      .where(eq(automations.userId, userId)),
  );
  if (userAutomations.length === 0) return 0;
  const byId = new Map(userAutomations.map((a) => [a.id, a]));
  const runs = await dbAll<typeof automationRuns.$inferSelect>(
    db
      .select()
      .from(automationRuns)
      .where(
        and(
          inArray(
            automationRuns.automationId,
            userAutomations.map((a) => a.id),
          ),
          eq(automationRuns.triageStatus, 'pending'),
          inArray(automationRuns.status, ['completed', 'failed']),
        ),
      )
      .orderBy(desc(automationRuns.startedAt))
      .limit(BACKFILL_LIMIT),
  );
  const projectNames = await loadProjectNameMap(userAutomations.map((a) => a.projectId));
  for (const run of runs) {
    const auto = byId.get(run.automationId);
    if (!auto) continue;
    const status: PulseItemStatus = run.status === 'failed' ? 'failed' : 'completed_unread';
    await upsertPulseIndexItem(userId, {
      entityType: 'automation_run',
      entityId: run.id,
      projectId: auto.projectId,
      projectName: projectNames.get(auto.projectId) ?? null,
      title: auto.name,
      status,
      summary: run.summary ? compactSnippet(run.summary) : `Automation ${run.status}`,
      deepLink: `/inbox/automations?projects=${encodeURIComponent(auto.projectId)}`,
      meta: { automationId: auto.id, threadId: run.threadId ?? null },
    });
  }
  return runs.length;
}

async function backfillWorkflowApprovals(userId: string): Promise<number> {
  const userRuns = await dbAll<{
    id: string;
    projectId: string | null;
    threadId: string | null;
    workflowName: string;
  }>(
    db
      .select({
        id: workflowRuns.id,
        projectId: workflowRuns.projectId,
        threadId: workflowRuns.threadId,
        workflowName: workflowRuns.workflowName,
      })
      .from(workflowRuns)
      .where(eq(workflowRuns.userId, userId)),
  );
  if (userRuns.length === 0) return 0;
  const runById = new Map(userRuns.map((r) => [r.id, r]));
  const approvals = await dbAll<typeof workflowRunApprovals.$inferSelect>(
    db
      .select()
      .from(workflowRunApprovals)
      .where(
        and(
          inArray(
            workflowRunApprovals.runId,
            userRuns.map((r) => r.id),
          ),
          eq(workflowRunApprovals.status, 'open'),
        ),
      )
      .limit(BACKFILL_LIMIT),
  );
  const projectNames = await loadProjectNameMap(userRuns.map((r) => r.projectId));
  for (const approval of approvals) {
    const run = runById.get(approval.runId);
    if (!run) continue;
    const deepLink =
      run.projectId && run.threadId
        ? `/projects/${run.projectId}/threads/${run.threadId}`
        : '/workflows';
    await upsertPulseIndexItem(userId, {
      entityType: 'workflow_approval',
      entityId: approval.id,
      projectId: run.projectId ?? null,
      projectName: run.projectId ? (projectNames.get(run.projectId) ?? null) : null,
      title: `Workflow: ${run.workflowName}`,
      status: 'waiting',
      summary: compactSnippet(approval.message),
      deepLink,
      meta: { threadId: run.threadId ?? null },
    });
  }
  return approvals.length;
}

/**
 * Populates `pulse_index` with already-pending Threads, Factory runs,
 * Automation runs, and Workflow approvals for a user (cold-start backfill).
 * Silent: does not enqueue proactive wakes.
 */
export async function backfillPulseIndex(userId: string): Promise<number> {
  const counts = await Promise.all([
    backfillThreads(userId),
    backfillFactoryRuns(userId),
    backfillAutomations(userId),
    backfillWorkflowApprovals(userId),
  ]);
  return counts.reduce((sum, n) => sum + n, 0);
}

/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 * @domain depends: RunnerAccess, StorageCleanupStore
 *
 * One storage cleanup run for one user (openspec `storage-cleanup`). The
 * server plans from its rows (`planWorktreeCleanup`); each project's
 * candidates go to the user's runner for that project, which checks them on
 * the checkout and removes them (`POST /api/worktrees/auto-cleanup`); scratch
 * candidates go to the user's general runner (`POST /api/threads/scratch-cleanup`).
 * Requests go only through `sendAsUser` (`withRunnerFor`: never another
 * user's runner). A runner that cannot be asked is reported, never replaced.
 */
import { parseStoredJson } from '@funny/shared/json-validation';
import {
  autoCleanupResult,
  type AutoCleanupRequest,
  type AutoCleanupResult,
  type ScratchCleanupRequest,
  type CleanupPlan,
  type CleanupReport,
  type CleanupThreadRow,
  effectiveProjectRules,
  planWorktreeCleanup,
  type ProjectWorktreeCleanup,
  type WorktreeCleanupPolicy,
} from '@funny/shared/worktree-cleanup';
import { eq } from 'drizzle-orm';

import { db, dbRun } from '../../db/index.js';
import * as schema from '../../db/schema.js';
import { log } from '../../lib/logger.js';
import type { BrowserEventSink } from '../runner-ports.js';
import type { RunnerPorts } from '../runner-thread-launcher.js';
import { sendAsUser } from '../thread-runner-requests.js';
import * as store from './store.js';

export type CleanupRunTrigger = CleanupReport['trigger'];

export interface CleanupRunDeps {
  getPolicy: (userId: string) => Promise<WorktreeCleanupPolicy>;
  loadThreads: (userId: string) => Promise<CleanupThreadRow[]>;
  getProjectOverrides: (projectIds: string[]) => Promise<Map<string, ProjectWorktreeCleanup>>;
  /** Sends a JSON POST to the user's runner for the route; answers the body, or why it failed. */
  post: (
    userId: string,
    path: string,
    query: Record<string, string>,
    body: AutoCleanupRequest | ScratchCleanupRequest,
  ) => Promise<{ ok: true; body: string | null } | { ok: false; error: string }>;
  /** A removed worktree no longer appears on its thread (nor its branch when deleted). */
  forgetWorktree: (threadId: string, branchDeleted: boolean) => Promise<void>;
  saveReport: (userId: string, report: CleanupReport) => Promise<void>;
  now: () => number;
}

function parseResult(body: string | null): AutoCleanupResult | null {
  if (!body) return null;
  const parsed = parseStoredJson(autoCleanupResult, body, 'runner cleanup answer');
  return parsed.ok ? parsed.value : null;
}

type PostResult = Awaited<ReturnType<CleanupRunDeps['post']>>;

/** The runner's answer, or the error to report when it cannot be read. */
function readAnswer(sent: PostResult): { result: AutoCleanupResult } | { error: string } {
  if (!sent.ok) return { error: sent.error };
  const result = parseResult(sent.body);
  return result ? { result } : { error: 'The runner sent an unreadable answer' };
}

/** The user's own projects that have a worktree thread. */
function ownWorktreeProjects(threads: CleanupThreadRow[]): string[] {
  return [
    ...new Set(
      threads.flatMap((t) =>
        !t.foreign && !t.isScratch && t.projectId && t.worktreePath ? [t.projectId] : [],
      ),
    ),
  ];
}

function newReport(
  startedAt: string,
  trigger: CleanupRunTrigger,
  plan: CleanupPlan,
): CleanupReport {
  return {
    startedAt,
    finishedAt: startedAt,
    trigger,
    removed: [],
    kept: plan.skipped.map((skip) => ({
      kind: 'worktree' as const,
      projectId: skip.projectId,
      path: skip.path,
      threadIds: skip.threadIds,
      reason: skip.reason,
    })),
    orphaned: [],
    errors: [],
  };
}

function projectRequest(
  projectId: string,
  manual: boolean,
  candidates: CleanupPlan['worktrees'],
): AutoCleanupRequest {
  return {
    projectId,
    listOrphans: manual,
    candidates: candidates.map((c) => ({
      threadId: c.threadIds[0] ?? null,
      worktreePath: c.worktreePath,
      branch: c.branch,
      triggers: c.triggers,
      conditional: c.conditional,
      keepLocalChanges: c.keepLocalChanges,
    })),
  };
}

export function createCleanupRun(deps: CleanupRunDeps) {
  /** Asks the project's runner to clean its candidates and records its answer. */
  async function cleanProject(
    userId: string,
    projectId: string,
    plan: CleanupPlan,
    manual: boolean,
    report: CleanupReport,
  ): Promise<void> {
    const candidates = plan.worktrees.filter((c) => c.projectId === projectId);
    const threadsOf = new Map(candidates.map((c) => [c.worktreePath, c.threadIds]));
    const body = projectRequest(projectId, manual, candidates);
    const sent = await deps.post(userId, '/api/worktrees/auto-cleanup', { projectId }, body);
    const answer = readAnswer(sent);
    if ('error' in answer) {
      report.errors.push({ projectId, message: answer.error });
      return;
    }
    const { result } = answer;
    for (const removed of result.removed) {
      for (const threadId of threadsOf.get(removed.path) ?? []) {
        await deps.forgetWorktree(threadId, removed.branchDeleted);
      }
      report.removed.push({
        kind: 'worktree',
        projectId,
        path: removed.path,
        threadId: removed.threadId,
        triggers: removed.triggers,
      });
    }
    for (const kept of result.kept) {
      report.kept.push({
        kind: 'worktree',
        projectId,
        path: kept.path,
        threadIds: threadsOf.get(kept.path) ?? (kept.threadId ? [kept.threadId] : []),
        reason: kept.reason,
        detail: kept.detail,
      });
    }
    for (const path of result.orphaned) report.orphaned.push({ projectId, path });
  }

  /** Asks the general runner to clean the scratch candidates and records its answer. */
  async function cleanScratch(
    userId: string,
    plan: CleanupPlan,
    report: CleanupReport,
  ): Promise<void> {
    if (plan.scratch.length === 0) return;
    const sent = await deps.post(
      userId,
      '/api/threads/scratch-cleanup',
      {},
      {
        candidates: plan.scratch,
      },
    );
    const answer = readAnswer(sent);
    if ('error' in answer) {
      report.errors.push({ projectId: null, message: answer.error });
      return;
    }
    for (const removed of answer.result.removed) {
      report.removed.push({
        kind: 'scratch',
        projectId: null,
        path: removed.path,
        threadId: removed.threadId,
        triggers: removed.triggers,
      });
    }
    for (const kept of answer.result.kept) {
      report.kept.push({
        kind: 'scratch',
        projectId: null,
        path: kept.path,
        threadIds: kept.threadId ? [kept.threadId] : [],
        reason: kept.reason,
        detail: kept.detail,
      });
    }
  }

  return async function runCleanup(
    userId: string,
    trigger: CleanupRunTrigger,
  ): Promise<CleanupReport> {
    const startedAt = new Date(deps.now()).toISOString();
    const manual = trigger === 'manual';
    const policy = await deps.getPolicy(userId);
    const threads = await deps.loadThreads(userId);
    const ownProjects = ownWorktreeProjects(threads);
    const overrides = await deps.getProjectOverrides(ownProjects);
    const rulesFor = (projectId: string) =>
      effectiveProjectRules(policy, overrides.get(projectId), { manual });
    const scratchOn = (policy.enabled || manual) && policy.includeScratch;
    const plan: CleanupPlan = planWorktreeCleanup({
      threads,
      rulesFor,
      scratchRules: scratchOn ? policy : null,
      now: deps.now(),
    });
    const report = newReport(startedAt, trigger, plan);

    // A manual run also lists each project's orphan folders (never removed).
    const projects = new Set(plan.worktrees.map((c) => c.projectId));
    if (manual) {
      for (const projectId of ownProjects) if (rulesFor(projectId)) projects.add(projectId);
    }
    for (const projectId of projects) {
      await cleanProject(userId, projectId, plan, manual, report);
    }
    await cleanScratch(userId, plan, report);

    report.finishedAt = new Date(deps.now()).toISOString();
    await deps.saveReport(userId, report);
    log.info('Storage cleanup run finished', {
      namespace: 'storage-cleanup',
      userId,
      trigger,
      removed: report.removed.length,
      kept: report.kept.length,
      orphaned: report.orphaned.length,
      errors: report.errors.length,
    });
    return report;
  };
}

/** Sends a cleanup request to the user's runner for the route (never another user's). */
export function runnerPost(ports: RunnerPorts): CleanupRunDeps['post'] {
  return async (userId, path, query, body) => {
    try {
      const sent = await sendAsUser(ports, userId, {
        method: 'POST',
        path,
        query,
        queryInPath: false,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (sent.isErr()) return { ok: false, error: `runner unavailable (${sent.error})` };
      if (sent.value.status >= 400) {
        return { ok: false, error: `the runner answered ${sent.value.status}` };
      }
      return { ok: true, body: sent.value.body };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  };
}

/** The live run: the store, the user's runner, and the owner's browsers told of each removal. */
export function liveCleanupRun(
  ports: RunnerPorts,
  browserEvents?: Pick<BrowserEventSink, 'toUser'>,
) {
  return createCleanupRun({
    getPolicy: store.getPolicy,
    loadThreads: store.loadCleanupThreads,
    getProjectOverrides: store.getProjectOverrides,
    post: runnerPost(ports),
    async forgetWorktree(threadId, branchDeleted) {
      const set = branchDeleted ? { worktreePath: null, branch: null } : { worktreePath: null };
      await dbRun(db.update(schema.threads).set(set).where(eq(schema.threads.id, threadId)));
      const row = await db
        .select({ userId: schema.threads.userId })
        .from(schema.threads)
        .where(eq(schema.threads.id, threadId));
      const ownerId = row[0]?.userId;
      if (ownerId) browserEvents?.toUser(ownerId, { type: 'thread:updated', threadId, data: set });
    },
    saveReport: store.saveReport,
    now: Date.now,
  });
}

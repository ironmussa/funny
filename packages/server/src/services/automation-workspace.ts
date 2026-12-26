/**
 * The workspace of an automation's run (openspec automation-workspace): a
 * thread of its own in a new worktree or a new sandbox. A run with a check waits until it is
 * ready; when a run ends, its workspace is removed (D6):
 *
 *   its agent never started   thread and workspace go, the run stays
 *   its agent worked          the thread stays for the inbox, without workspace
 *
 * `automation_runs.workspace_cleared_at` says it is done. What could not be
 * removed (the runner is offline) is tried again by the hourly sweep.
 *
 * @domain subdomain: Automation
 * @domain type: app-service
 * @domain layer: application
 */

import { sleep } from '@funny/shared/async';
import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { and, desc, eq } from 'drizzle-orm';
import { err, ok, type Result } from 'neverthrow';
import { z } from 'zod';

import { db, dbGet } from '../db/index.js';
import * as schema from '../db/schema.js';
import { log } from '../lib/logger.js';
import { toThread } from '../lib/thread-response.js';
import * as automationRepo from './automation-repository.js';
import { runRunnerPorts } from './automation-runner-ports.js';
import { relayToUser } from './browser-events.js';
import type { RunnerPorts } from './runner-thread-launcher.js';
import { threadsUsingWorktree } from './storage-cleanup/index.js';
import { deleteThreadFromServer } from './thread-deletion.js';
import { retireThreadSandbox } from './thread-sandboxes/sandbox-lifecycle.js';
import { sqlThreadSandboxStore } from './thread-sandboxes/thread-sandbox-store.js';
import {
  isThreadInUse,
  requestThreadWorkspaceCleanup,
  type ThreadWorkspace,
  workspaceToRemoveOnDelete,
} from './thread-workspace-cleanup.js';

const ns = 'automation';

type ThreadRow = typeof schema.threads.$inferSelect;

const threadRow = (id: string): Promise<ThreadRow | undefined> =>
  dbGet<ThreadRow>(db.select().from(schema.threads).where(eq(schema.threads.id, id)));

// ── Preparing ────────────────────────────────────────────────────

const preparation = z.object({ error: z.string().optional(), branch: z.string().optional() });

/** What the runner said when it prepared the thread's worktree, or could not. */
async function preparationOf(threadId: string): Promise<z.infer<typeof preparation>> {
  const { threadEvents: events } = schema;
  const row = await dbGet<{ data: string }>(
    db
      .select({ data: events.data })
      .from(events)
      .where(and(eq(events.threadId, threadId), eq(events.eventType, 'worktree:created')))
      .orderBy(desc(events.createdAt))
      .limit(1),
  );
  const parsed = row && parseStoredJson(preparation, row.data, 'worktree card');
  return parsed?.ok ? parsed.value : {};
}

const inSandbox = (thread: ThreadRow) => thread.runtime === 'sandbox';

async function preparationError(thread: ThreadRow): Promise<string> {
  if (!inSandbox(thread)) {
    return (await preparationOf(thread.id)).error || 'its worktree could not be prepared';
  }
  const sandbox = await sqlThreadSandboxStore.get(thread.id);
  return sandbox.unwrapOr(null)?.error || 'its sandbox could not be prepared';
}

export interface WorkspaceWait {
  now: () => Date;
  /** Stops waiting: the server stops. */
  signal: AbortSignal;
  pollMs: number;
  deadline: Date;
}

/** Wait until the thread, whose agent is held, has its workspace. Null: the server is stopping. */
export async function waitForWorkspace(
  threadId: string,
  { now, signal, pollMs, deadline }: WorkspaceWait,
): Promise<Result<void, string> | null> {
  while (now() < deadline) {
    const thread = await threadRow(threadId);
    if (!thread) return err('its thread was deleted');
    if (thread.status === 'idle') return ok(undefined);
    if (thread.status === 'failed') return err(await preparationError(thread));
    if (thread.status !== 'setting_up') return err('its thread was used before the check ran');
    try {
      await sleep(pollMs, signal);
    } catch {
      return null;
    }
  }
  return err('it was not ready in time');
}

// ── Removing ─────────────────────────────────────────────────────

/** A run whose workspace could not be removed in this time is left alone. */
const CLEAR_ATTEMPTS_MS = 14 * 24 * 60 * 60_000;

/**
 * The thread's worktree, with the branch funny made for it. The branch its row
 * names follows the checkout: a check that switched to a branch of the member
 * must not have that one deleted.
 */
async function runWorkspace(thread: ThreadRow): Promise<ThreadWorkspace | null> {
  const workspace = workspaceToRemoveOnDelete(toThread(thread));
  if (!workspace) return null;
  return { ...workspace, branch: (await preparationOf(thread.id)).branch ?? null };
}

/** Remove `workspace` unless another thread (a fork) works in it too. Whether it is done. */
async function removeWorkspace(
  ports: RunnerPorts,
  userId: string,
  workspace: ThreadWorkspace | null,
): Promise<boolean> {
  if (!workspace) return true;
  const users = await threadsUsingWorktree(workspace.worktreePath);
  if (users.some((id) => id !== workspace.id)) return true;
  const removed = await requestThreadWorkspaceCleanup(ports, {
    userId,
    thread: workspace,
    deleteBranch: true,
    reason: 'automation-ended',
    willRetry: true,
  });
  return removed.isOk();
}

/** Where a held thread may stand while its agent has not started. */
const BEFORE_AGENT = new Set(['setting_up', 'idle', 'failed']);

/** Whether the thread's agent was ever given something to do. */
async function agentStarted({ id: threadId, status }: ThreadRow): Promise<boolean> {
  if (!BEFORE_AGENT.has(status)) return true;
  const { messages } = schema;
  const first = await dbGet<{ id: string }>(
    db.select({ id: messages.id }).from(messages).where(eq(messages.threadId, threadId)).limit(1),
  );
  return first !== undefined;
}

/**
 * Remove a thread whose agent never started, its workspace first. `unlink`
 * runs in between: deleting a thread deletes the run that names it.
 */
async function discardThread(
  ports: RunnerPorts,
  thread: ThreadRow,
  unlink: () => Promise<void>,
): Promise<void> {
  // One still being prepared has no path yet: its runner undoes it when the thread is gone.
  const workspace = await runWorkspace(thread);
  if (!(await removeWorkspace(ports, thread.userId, workspace))) return;
  await unlink();
  await deleteThreadFromServer(thread.id);
  relayToUser(thread.userId, {
    type: 'thread:deleted',
    threadId: thread.id,
    data: { projectId: thread.projectId ?? '' },
  });
}

/** Remove the workspace of an ended run, once. One that is still in use waits for the sweep. */
async function clearRun(ports: RunnerPorts, runId: string): Promise<void> {
  const run = await automationRepo.uncleanedRun(runId);
  if (!run) return;
  const cleared = (change: { threadId?: null } = {}) =>
    automationRepo.markWorkspaceCleared(runId, change);
  const thread = run.threadId === null ? undefined : await threadRow(run.threadId);
  if (!thread) return cleared();
  if (!(await agentStarted(thread))) {
    return discardThread(ports, thread, () => cleared({ threadId: null }));
  }
  if (isThreadInUse(thread.status)) return;
  // A sandbox thread stays readable, and a later message of its owner opens a new machine.
  const removed = inSandbox(thread)
    ? await retireThreadSandbox(thread.id)
    : await removeWorkspace(ports, thread.userId, await runWorkspace(thread));
  if (removed) await cleared();
}

const removals = new Set<Promise<void>>();

/** Remove an ended run's workspace in the background. Never fails: the sweep tries again. */
export function clearRunWorkspace(runId: string): Promise<void> {
  const ports = runRunnerPorts();
  if (!ports) return Promise.resolve();
  const removal: Promise<void> = clearRun(ports, runId)
    .catch((error) => {
      log.error("The workspace of an automation's run could not be removed", {
        namespace: ns,
        runId,
        error: errorMessage(error),
      });
    })
    .finally(() => removals.delete(removal));
  removals.add(removal);
  return removal;
}

/** Settles when the removals under way ended (tests). */
export const workspacesSettled = async (): Promise<void> => void (await Promise.all(removals));

/** Try again the ended runs whose workspace is still there. */
export async function clearEndedWorkspaces(now: Date): Promise<void> {
  const since = new Date(now.getTime() - CLEAR_ATTEMPTS_MS).toISOString();
  for (const id of await automationRepo.uncleanedRuns(since)) await clearRunWorkspace(id);
}

/** Remove the thread prepared for a run that no longer exists, or ended without it. */
export async function discardRunThread(threadId: string): Promise<void> {
  const ports = runRunnerPorts();
  const thread = await threadRow(threadId);
  if (!ports || !thread || (await agentStarted(thread))) return;
  await discardThread(ports, thread, async () => undefined);
}

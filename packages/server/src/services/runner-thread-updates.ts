/**
 * @domain subdomain: Team Collaboration
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 *
 * Which columns of a thread its runner may change (`data:update_thread`).
 */

import type { JsonObject } from '@bufbuild/protobuf';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

import { db, dbGet } from '../db/index.js';
import * as schema from '../db/schema.js';
import { audit } from '../lib/audit.js';

/**
 * Columns that decide who owns a thread, what it belongs to and which machine
 * it runs on. The data channel's ownership check runs on the thread as it is, so
 * a runner that could write these would move its own thread to another user or
 * into a project it cannot reach, or a sandbox thread (`runtime`) onto its
 * owner's machine. The runner never sets them; drop them and audit the attempt.
 */
const RUNNER_IMMUTABLE_THREAD_FIELDS = new Set([
  'id',
  'userId',
  'projectId',
  'isScratch',
  'runtime',
  'createdBy',
  'externalRequestId',
  'parentThreadId',
  // Where its text came from, which the owner's tools are decided by.
  'source',
  'runnerId',
  'createdAt',
  // What its agent is held to. Set when the thread is created, never after.
  'readOnly',
  'toolPolicy',
  'stageEnvironment',
  'acceptsThreadMessages',
  // The owner's pause of the follow-up queue.
  'queuePaused',
]);

/**
 * Columns a sandbox runner may not write either, on its own thread: which
 * checkout the owner's machine cleans up. A local
 * runner does write `mode` and `worktreePath`, when it creates the worktree.
 */
const SANDBOX_IMMUTABLE_THREAD_FIELDS = new Set([
  'mode',
  'worktreePath',
  'containerUrl',
  'containerName',
]);

/**
 * A runner's `data:update_thread` updates: an object of column changes. Any
 * other value (missing, a primitive, an array) changes nothing.
 */
const runnerThreadUpdatesSchema = z.record(z.string(), z.json()).catch({});
export type RunnerThreadUpdates = z.output<typeof runnerThreadUpdatesSchema>;

async function isFactoryThread(threadId: string): Promise<boolean> {
  const row = await dbGet(
    db
      .select({ source: schema.threads.source })
      .from(schema.threads)
      .where(eq(schema.threads.id, threadId)),
  );
  return row?.source === 'factory';
}

function stripRunnerImmutableThreadFields(
  runnerUserId: string | null,
  threadId: string,
  updates: RunnerThreadUpdates,
  { fromSandbox, ofFactory }: { fromSandbox: boolean; ofFactory: boolean },
): JsonObject {
  // The updates arrive as the decoded `Struct` of an `UpdateThread` operation.
  const allowed: JsonObject = {};
  const refused: string[] = [];
  for (const [key, value] of Object.entries(updates)) {
    if (
      RUNNER_IMMUTABLE_THREAD_FIELDS.has(key) ||
      (fromSandbox && SANDBOX_IMMUTABLE_THREAD_FIELDS.has(key)) ||
      // The factory finds a thread an interrupted step started by its title.
      (ofFactory && key === 'title')
    )
      refused.push(key);
    else allowed[key] = value;
  }
  if (refused.length > 0) {
    audit({
      action: 'authz.cross_tenant_refused',
      actorId: runnerUserId,
      detail: 'Runner tried to change immutable thread fields',
      meta: { threadId, fields: refused },
    });
  }
  return allowed;
}

/**
 * What a runner asked to change of a thread, and the part of it a runner may:
 * the rest is dropped and audited.
 */
export async function allowedThreadUpdates(
  runner: { userId: string | null; sandbox: boolean },
  payload: { threadId: string; updates?: unknown },
): Promise<{ requested: RunnerThreadUpdates; updates: JsonObject }> {
  const requested = runnerThreadUpdatesSchema.parse(payload.updates);
  const ofFactory = 'title' in requested && (await isFactoryThread(payload.threadId));
  const updates = stripRunnerImmutableThreadFields(runner.userId, payload.threadId, requested, {
    fromSandbox: runner.sandbox,
    ofFactory,
  });
  return { requested, updates };
}

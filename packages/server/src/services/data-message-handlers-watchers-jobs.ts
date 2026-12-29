/**
 * @domain subdomain: Team Collaboration
 * @domain subdomain-type: supporting
 * @domain type: handler
 * @domain layer: application
 *
 * Executors for the runner → server data messages about agent watchers and
 * jobs, part of the dispatch table in `data-message-handlers.ts`. The same
 * guards apply: callers run the ownership and project-scope checks first.
 */

import { isJobPid } from '@funny/shared/job-kinds';
import type { JobPatch, WatcherPatch } from '@funny/shared/repositories';
import { z } from 'zod';

import { repos } from '../db/repos.js';
import { isNumber, isString } from '../lib/value-guards.js';
import type { DataOperationHandlers } from './data-message-handler-types.js';
import { rearmsWatcher } from './data-scope.js';

type WatcherRow = Parameters<ReturnType<typeof repos.watchers>['insert']>[0];

// ── Watcher / job patch allow-lists ──────────────────────────────

/** A runner-sent patch's own fields (the decoded `Struct` of a watcher / job update). */
type PatchFields = ReadonlyMap<string, unknown>;

/** Keep `patch[key]` when it passes `ok`; drop it otherwise. */
function copyIf<K extends string, T>(
  out: Partial<Record<K, T>>,
  patch: PatchFields,
  key: K,
  ok: (v: unknown) => v is T,
): void {
  const value = patch.get(key);
  if (patch.has(key) && ok(value)) out[key] = value;
}
const isNum = (v: unknown): v is number => isNumber(v) && Number.isFinite(v);
const isNumOrNull = (v: unknown): v is number | null => v === null || isNum(v);
const isPidOrNull = (v: unknown): v is number | null => v === null || (isNum(v) && isJobPid(v));
const isStr = (v: unknown): v is string => isString(v);
/** A job's kind changes one way only: a command becomes a service (the user stopped waiting). */
const isServiceKind = (v: unknown): v is 'service' => v === 'service';
/** A runner's watcher / job patch: an object of fields; any other value patches nothing. */
const runnerPatchSchema = z
  .record(z.string(), z.unknown())
  .catch({})
  .transform((fields): PatchFields => new Map(Object.entries(fields)));
type RunnerPatch = z.output<typeof runnerPatchSchema>;

/**
 * Fields a runner may change on its own watcher — never owner, thread, key,
 * or caps. Values are type-checked; anything else is dropped.
 */
function pickWatcherPatch(patch: RunnerPatch): WatcherPatch {
  const out: Partial<Record<keyof WatcherPatch, string | number>> = {};
  copyIf(out, patch, 'nextWakeAt', isNum);
  copyIf(out, patch, 'lastDelayMs', isNum);
  copyIf(out, patch, 'wakeCount', isNum);
  copyIf(out, patch, 'status', isStr);
  copyIf(out, patch, 'updatedAt', isStr);
  // SAFETY: the numeric fields passed `isNum`; `status` is any string the
  // runner sent, stored unchecked as it always was.
  return out as WatcherPatch;
}

/**
 * Fields a runner may change on its own job. `logPath`/`exitPath`/`command`/
 * `cwd` are fixed at insert (the victim-file-read primitive), and `userId`/
 * `threadId` are never re-assignable. `pid` stays patchable because the
 * ownership guard already restricts updates to the runner user's own jobs.
 */
function pickJobPatch(patch: RunnerPatch): JobPatch {
  const out: Partial<Record<keyof JobPatch, string | number | null>> = {};
  copyIf(out, patch, 'pid', isPidOrNull);
  copyIf(out, patch, 'status', isStr);
  copyIf(out, patch, 'exitCode', isNumOrNull);
  copyIf(out, patch, 'kind', isServiceKind);
  copyIf(out, patch, 'updatedAt', isStr);
  // SAFETY: `pid` passed `isPidOrNull` and `exitCode` `isNumOrNull`; `status` is any string the
  // runner sent, stored unchecked as it always was.
  return out as JobPatch;
}

/**
 * Watcher/job ops that carry no entity are scoped to the runner's owner.
 * Without an owner (an empty id would mean "every user" to the list queries)
 * they never run — they return an empty list.
 */
const OWNER_SCOPED_LIST_FALLBACK = [] as const;

/** Dispatch entries for the watcher and job `data:*` types. */
export const WATCHER_JOB_DATA_HANDLERS = {
  // ── Agent watchers (deferred-wake "snooze") ──────────────────
  // Every op acts as the runner's owner: inserts force row.userId, updates go
  // through typed patch allow-lists, and lists are owner-scoped (never "all").
  // By-id and by-thread ops were already owner-checked by data-ownership.ts.
  'data:watcher_insert': async ({ ownerId, runnerId, input }) => {
    // SAFETY: the runner's watcher row, stored as sent as it always was: the input
    // check says it is a JSON record, and its fields are not described yet.
    const row = { ...input.payload.row, userId: ownerId, runnerId } as WatcherRow;
    await repos.watchers().insert(row);
    return { type: 'data:watcher_insert_response', ok: true };
  },
  'data:watcher_get': async ({ input }) => {
    const watcher = await repos.watchers().getById(input.payload.id);
    return { type: 'data:watcher_get_response', watcher: watcher ?? null };
  },
  'data:watcher_get_live_by_thread_key': async ({ input }) => {
    const watcher = await repos
      .watchers()
      .getLiveByThreadKey(input.payload.threadId, input.payload.key);
    return {
      type: 'data:watcher_get_live_by_thread_key_response',
      watcher: watcher ?? null,
    };
  },
  'data:watcher_list_pending': async ({ ownerId }) => ({
    type: 'data:watcher_list_pending_response',
    watchers: ownerId ? await repos.watchers().listPending(ownerId) : OWNER_SCOPED_LIST_FALLBACK,
  }),
  'data:watcher_list_due': async ({ ownerId, input }) => ({
    type: 'data:watcher_list_due_response',
    watchers: ownerId
      ? await repos.watchers().listDue(input.payload.now, ownerId)
      : OWNER_SCOPED_LIST_FALLBACK,
  }),
  'data:watcher_list_by_user': async ({ ownerId }) => ({
    type: 'data:watcher_list_by_user_response',
    watchers: ownerId ? await repos.watchers().listByUser(ownerId) : OWNER_SCOPED_LIST_FALLBACK,
  }),
  'data:watcher_update': async ({ runnerId, input }) => {
    // `applied: false` — the watcher is no longer in a status this write is legal from.
    const expected = input.payload.expectedNextWakeAt;
    const patch = pickWatcherPatch(runnerPatchSchema.parse(input.payload.patch));
    // The agent re-armed it here, so here is where it wakes the agent.
    if (rearmsWatcher(patch)) patch.runnerId = runnerId;
    const applied = await repos
      .watchers()
      .update(
        input.payload.id,
        patch,
        isNum(expected) ? { expectedNextWakeAt: expected } : undefined,
      );
    return { type: 'data:watcher_update_response', ok: true, applied };
  },
  'data:watcher_delete_by_thread': async ({ input }) => {
    await repos.watchers().deleteByThread(input.payload.threadId);
    return { type: 'data:watcher_delete_by_thread_response', ok: true };
  },

  // ── Agent jobs ───────────────────────────────────────────────
  'data:job_insert': async ({ ownerId, runnerId, input }) => {
    const { row } = input.payload;
    await repos.jobs().insert({
      ...row,
      userId: ownerId,
      runnerId,
      cwd: row.cwd ?? null,
      label: row.label ?? null,
      pid: row.pid ?? null,
      exitCode: null,
    });
    return { type: 'data:job_insert_response', ok: true };
  },
  'data:job_get': async ({ input }) => {
    const job = await repos.jobs().getById(input.payload.id);
    return { type: 'data:job_get_response', job: job ?? null };
  },
  'data:job_list_running': async ({ ownerId }) => ({
    type: 'data:job_list_running_response',
    jobs: ownerId ? await repos.jobs().listRunning(ownerId) : OWNER_SCOPED_LIST_FALLBACK,
  }),
  'data:job_list_by_user': async ({ ownerId }) => ({
    type: 'data:job_list_by_user_response',
    jobs: ownerId ? await repos.jobs().listByUser(ownerId) : OWNER_SCOPED_LIST_FALLBACK,
  }),
  'data:job_update': async ({ input }) => {
    const applied = await repos
      .jobs()
      .update(input.payload.id, pickJobPatch(runnerPatchSchema.parse(input.payload.patch)));
    return { type: 'data:job_update_response', ok: true, applied };
  },
  'data:job_delete_by_thread': async ({ input }) => {
    await repos.jobs().deleteByThread(input.payload.threadId);
    return { type: 'data:job_delete_by_thread_response', ok: true };
  },
} satisfies Partial<DataOperationHandlers>;

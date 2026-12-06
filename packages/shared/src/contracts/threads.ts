/**
 * `/api/threads` contract for the routes the server answers from its own DB:
 * the lists, the detail view, and the field updates. Creation, fork and the
 * agent operations are proxied to the runner and are not covered here.
 */

import { z } from 'zod';

import type { PermissionMode, ThreadMode, ThreadStage, ThreadStatus } from '../primitives.js';
import type { Thread } from '../types/thread.js';

/**
 * Every value of the union `U`, as a tuple: an extra value or a missing one is
 * a compile error, so the zod enums cannot fall behind the types.
 */
const allOf =
  <U extends string>() =>
  <const T extends readonly [U, ...U[]]>(
    values: T & ([U] extends [T[number]] ? unknown : 'missing a value of the union'),
  ): T =>
    values;

export const THREAD_STATUS_VALUES = allOf<ThreadStatus>()([
  'setting_up',
  'idle',
  'pending',
  'running',
  'waiting',
  'completed',
  'failed',
  'stopped',
  'interrupted',
]);

export const THREAD_STAGE_VALUES = allOf<ThreadStage>()([
  'backlog',
  'planning',
  'in_progress',
  'review',
  'done',
  'archived',
]);

export const PERMISSION_MODE_VALUES = allOf<PermissionMode>()([
  'plan',
  'auto',
  'autoEdit',
  'confirmEdit',
  'ask',
]);

const THREAD_MODE_VALUES = allOf<ThreadMode>()(['local', 'worktree']);

// ── Query helpers ────────────────────────────────────────────────
// List queries have always clamped out-of-range paging instead of refusing it,
// and read flags as the literal string "true"; these keep that behavior.

function isNumber(value: unknown): value is number {
  return typeof value === 'number';
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

/** An integer clamped to [min, max]; missing or unparsable gives `fallback`. */
const clampedInt = (fallback: number, min: number, max: number) =>
  z
    .union([z.number(), z.string()])
    .optional()
    .transform((value) => {
      const n = isNumber(value) ? value : Number.parseInt(value ?? '', 10);
      return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : fallback;
    });

/** True only for `true` / `"true"`. */
const queryFlag = z
  .union([z.boolean(), z.string()])
  .optional()
  .transform((value) => value === true || value === 'true');

const listQuery = z.object({
  projectId: z.string().optional(),
  designId: z.string().optional(),
  includeArchived: queryFlag,
  isScratch: queryFlag,
  limit: clampedInt(50, 1, 200),
  offset: clampedInt(0, 0, Number.MAX_SAFE_INTEGER),
  /**
   * Only threads changed in the last this many milliseconds (any project
   * when `projectId` is absent). A duration, not a timestamp, so the client's
   * clock never meets the server's. One request replaces a list per project
   * when a tab comes back.
   */
  changedWithinMs: z
    .number()
    .int()
    .positive()
    .max(7 * 24 * 60 * 60_000)
    .optional(),
});

const scratchQuery = z.object({
  limit: clampedInt(50, 1, 200),
  offset: clampedInt(0, 0, Number.MAX_SAFE_INTEGER),
});

const archivedQuery = z.object({
  page: clampedInt(1, 1, Number.MAX_SAFE_INTEGER),
  limit: clampedInt(100, 1, 1000),
  search: z.string().optional(),
  projectId: z.string().optional(),
});

const messagesQuery = z.object({
  cursor: z.string().optional(),
  limit: clampedInt(50, 1, 200),
  // Anything but "after" has always meant "before".
  direction: z
    .unknown()
    .optional()
    .transform((value): 'before' | 'after' => (value === 'after' ? 'after' : 'before')),
});

/**
 * `GET /api/threads/:id/comments`: one page, counted back from the newest
 * comment (`offset` 0 is the latest `limit`), returned oldest first.
 */
export const threadCommentsQuery = z.object({
  limit: clampedInt(200, 1, 500),
  offset: clampedInt(0, 0, Number.MAX_SAFE_INTEGER),
});

const messageSearchQuery = z.object({
  q: z.string().optional(),
  limit: clampedInt(100, 1, 200),
  caseSensitive: queryFlag,
});

const contentSearchQuery = z.object({
  q: z.string().optional(),
  projectId: z.string().optional(),
  caseSensitive: queryFlag,
});

/**
 * The answer of `threads.searchContent`: the IDs of the caller's threads whose
 * title or messages match, a content snippet per message match, and the
 * matching rows themselves (title matches first, capped), so a list can show
 * results it has not paged in.
 */
export interface ThreadContentSearchResult {
  threadIds: string[];
  snippets: Record<string, string>;
  threads: Thread[];
}

export interface MessageSearchResult {
  messageId: string;
  role: string;
  content: string;
  timestamp: string;
  snippet: string;
}

const detailQuery = z.object({
  messageLimit: z.coerce.number().int().min(1).max(200).optional(),
  messageProgress: z.coerce.number().min(0).max(1).optional(),
  messageAnchorId: z.string().min(1).optional(),
});

// ── Bodies ───────────────────────────────────────────────────────

// Security CR-4: `worktreePath` is intentionally NOT writable. It is set only
// by the runtime's `createWorktree` flow and names a directory the runner
// trusts as an agent cwd. Unknown keys are dropped, as before, but every
// accepted key now has a type.
export const threadPatchBody = z.object({
  title: z.string().optional(),
  status: z.enum(THREAD_STATUS_VALUES).optional(),
  stage: z.enum(THREAD_STAGE_VALUES).optional(),
  archived: z.boolean().optional(),
  pinned: z.boolean().optional(),
  model: z.string().min(1).optional(),
  mode: z.enum(THREAD_MODE_VALUES).optional(),
  branch: z.string().nullable().optional(),
  baseBranch: z.string().nullable().optional(),
  permissionMode: z.enum(PERMISSION_MODE_VALUES).optional(),
  provider: z.string().min(1).optional(),
});

const permissionModeBody = z.object({ permissionMode: z.enum(PERMISSION_MODE_VALUES) });

/** `{ value, reason }` for the pipeline DSL's `set_status` / `set_stage` actions. */
const lifecycleValueBody = <const T extends readonly [string, ...string[]]>(
  field: string,
  values: T,
) =>
  z.object({
    value: z.enum(values, {
      error: (issue) =>
        isString(issue.input)
          ? `Invalid ${field} "${issue.input}". Allowed: ${values.join(', ')}`
          : 'Missing required string field "value"',
    }),
    // A non-string reason has always been ignored rather than refused.
    reason: z
      .unknown()
      .optional()
      .transform((reason) => (isString(reason) ? reason : undefined)),
  });

export type ThreadPatchRequest = z.input<typeof threadPatchBody>;

export interface ArchivedThreadsResponse {
  threads: Thread[];
  total: number;
  page: number;
  limit: number;
}

/**
 * The query of each thread read, served over tRPC (`@funny/api` `threads`
 * router) and over REST for the callers outside the web client.
 */
export const threadQueries = {
  list: listQuery,
  scratch: scratchQuery,
  archived: archivedQuery,
  get: detailQuery,
  messages: messagesQuery,
  searchMessages: messageSearchQuery,
  searchContent: contentSearchQuery,
};

/**
 * The query of `DELETE /api/threads/:id` (track-funny-actions): whether the
 * worktree thread's branch goes with its worktree. Absent means keep it.
 */
export const threadDeleteQuery = z
  .object({ deleteBranch: z.enum(['true', 'false']).optional() })
  .strip();

export type ThreadDeleteQuery = z.input<typeof threadDeleteQuery>;

/** The body of each thread field update. */
export const threadBodies = {
  update: threadPatchBody,
  setPermissionMode: permissionModeBody,
  setStatus: lifecycleValueBody('status', THREAD_STATUS_VALUES),
  setStage: lifecycleValueBody('stage', THREAD_STAGE_VALUES),
};

/** The validated query of one thread read. */
export type ThreadQuery<K extends keyof typeof threadQueries> = z.output<(typeof threadQueries)[K]>;

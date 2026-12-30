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

/** The stages an agent may move a thread to: only a person archives one. */
export const AGENT_THREAD_STAGES: readonly ThreadStage[] = THREAD_STAGE_VALUES.filter(
  (stage) => stage !== 'archived',
);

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

/** Most projects one `list` call covers with `projectIds`. */
const LIST_PROJECT_IDS_MAX = 500;

const listQuery = z.object({
  projectId: z.string().optional(),
  /** Threads of any of these projects (a kanban column over several projects). */
  projectIds: z.array(z.string().min(1)).min(1).max(LIST_PROJECT_IDS_MAX).optional(),
  /** One kanban column: `archived` is the archived threads, whatever `includeArchived` says. */
  stage: z.enum(THREAD_STAGE_VALUES).optional(),
  designId: z.string().optional(),
  includeArchived: queryFlag,
  isScratch: queryFlag,
  limit: clampedInt(50, 1, 200),
  offset: clampedInt(0, 0, Number.MAX_SAFE_INTEGER),
  /**
   * `updated`: the threads that changed last first (any project when
   * `projectId` is absent), instead of pinned and then by activity. A tab
   * that comes back reads the latest ones with one request.
   */
  sort: z.enum(['list', 'updated']).optional(),
});

/** Most project lists one `projectLists` call reads. */
export const PROJECT_LISTS_MAX = 100;

/**
 * The first page of several projects' lists in one call (each with its own
 * `limit`), for a view that shows many projects at once: one request and one
 * render instead of one per project.
 */
const projectListsQuery = z.object({
  lists: z
    .array(z.object({ projectId: z.string().min(1), limit: clampedInt(50, 1, 200) }))
    .min(1)
    .max(PROJECT_LISTS_MAX),
  includeArchived: queryFlag,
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

/**
 * Send each message image as a URL instead of its base64 (openspec
 * `message-image-references`). Opt-in: an older client shows only base64.
 */
const imageRefs = z.boolean().optional();

const messagesQuery = z.object({
  imageRefs,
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

/** The longest text a thread search accepts: the database compares all of it with every message. */
export const SEARCH_QUERY_MAX_LENGTH = 200;

const searchText = z.string().max(SEARCH_QUERY_MAX_LENGTH).optional();

const messageSearchQuery = z.object({
  q: searchText,
  limit: clampedInt(100, 1, 200),
  caseSensitive: queryFlag,
});

const contentSearchQuery = z.object({
  q: searchText,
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

/**
 * One message of `threads.searchMessages`. It carries no content (a long
 * thread's matches would weigh megabytes): `matchCount` is the number of
 * occurrences of the query in the content (`findTextSearchMatches`, the same
 * matching the rendered message highlights), and the snippet is the text
 * around the first one.
 */
export interface MessageSearchResult {
  messageId: string;
  role: string;
  timestamp: string;
  matchCount: number;
  snippet: string;
}

const detailQuery = z.object({
  imageRefs,
  messageLimit: z.coerce.number().int().min(1).max(200).optional(),
  messageProgress: z.coerce.number().min(0).max(1).optional(),
  messageAnchorId: z.string().min(1).optional(),
});

/** One tool call of the thread whose whole output to read (`threads.toolCallOutput`). */
const toolCallOutputQuery = z.object({ toolCallId: z.string().min(1) });

/**
 * The answer of `threads.toolCallOutput`: the whole output of a tool call the
 * thread view holds truncated (`@funny/shared/tool-output`). `null` while the
 * call has no output yet.
 */
export interface ToolCallOutputResponse {
  toolCallId: string;
  output: string | null;
}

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
  projectLists: projectListsQuery,
  scratch: scratchQuery,
  archived: archivedQuery,
  get: detailQuery,
  messages: messagesQuery,
  searchMessages: messageSearchQuery,
  searchContent: contentSearchQuery,
  toolCallOutput: toolCallOutputQuery,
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
  reorderQueue: z.object({ messageIds: z.array(z.string().min(1)).min(1).max(1000) }),
  /** Without `messageId` the queue goes on; with one, that message is sent now. */
  runQueue: z.object({ messageId: z.string().min(1).optional() }),
};

/** A thread's follow-up queue after a change to it. */
export interface QueueSummary {
  queuedCount: number;
  paused: boolean;
}

/** The validated query of one thread read. */
export type ThreadQuery<K extends keyof typeof threadQueries> = z.output<(typeof threadQueries)[K]>;

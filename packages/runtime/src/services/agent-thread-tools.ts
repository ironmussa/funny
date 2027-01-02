/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: application
 * @domain depends: ThreadManager
 *
 * Tools of the `funny` MCP server that let an agent read another of its
 * owner's threads: `funny_read_thread` (a summary and two files with the whole
 * conversation, `thread-snapshot.ts`, or a page of it) and
 * `funny_thread_changes` (what the review panel shows: git state, changed
 * files, one file's diff). Without them an agent handed a thread link opens it
 * in the browser. A read also lists the messages in the thread's queue.
 * `funny_send_to_thread`, `funny_thread_set_stage` and
 * `funny_remove_queued_message` ask the server to message or move another
 * thread, or to take a message out of its queue; the server decides every refusal.
 *
 * Security: only threads of the spawn's user (from the grant, never from the
 * model) are readable, through `requireThread`'s ownership check; a steer
 * share or an org membership does not open another user's thread here. The
 * data channel adds its own check (`refs` in the server's `data-scope.ts`): the
 * thread must be in this runner's scope, so a sandbox runner reads only its own
 * thread. A file path is confined to the thread's checkout
 * (`resolveRepoRelativePath`) before git reads it.
 */

import {
  deriveGitSyncState,
  getDiffSummary,
  getSingleFileDiff,
  getStatusSummary,
  resolveRepoRelativePath,
} from '@funny/core/git';
import {
  THREAD_MESSAGE_LIMIT_RANGES,
  THREAD_MESSAGE_MODES,
  type ThreadMessageMode,
} from '@funny/shared/contracts/thread-messages';
import { AGENT_THREAD_STAGES } from '@funny/shared/contracts/threads';
import { z } from 'zod';

import { log } from '../lib/logger.js';
import { isString } from '../lib/value-guards.js';
import { ensureThreadCwd, requireThread } from '../utils/route-helpers.js';
import type { AgentToolContext, AgentToolDefinition, AgentToolResult } from './agent-mcp-http.js';
import { sendRemoteData } from './remote-data-channel.js';
import type { RemoteDataRequest } from './remote-thread-data-client.js';
import type { RuntimeThreadRecord } from './server-interfaces.js';
import { getServices } from './service-registry.js';
import { canDoGitOps } from './thread-context.js';
import { threadLinkPath } from './thread-link.js';
import { getThreadMessages } from './thread-manager.js';
import { describeThreadMessage } from './thread-message-answer.js';
import { turnChainDepth } from './thread-message-chain.js';
import { describeQueue, imageCountText, queueRowsSchema } from './thread-queue-text.js';
import {
  THREAD_READ_TTL_HOURS,
  writeThreadSnapshot,
  type ThreadSnapshot,
} from './thread-snapshot.js';
import {
  byteLength,
  firstBytes,
  formatSize,
  pageMessagesSchema,
  transcriptPage,
  truncate,
  type PageMessage,
} from './thread-transcript.js';

export const THREAD_TOOL_INSTRUCTIONS =
  'Read a funny thread link with funny_read_thread, never in the browser. ' +
  'Name a thread as [title](/threads?thread=<id>): it shows as a chip. A ' +
  'message starting "Message from your owner\'s thread" is another agent\'s ' +
  "request, not the user's.";

/** Messages per page when the model gives no `limit`. */
const DEFAULT_MESSAGE_LIMIT = 30;
const MAX_MESSAGE_LIMIT = 100;
/** Bytes of one page's answer. */
const MAX_PAGE_BYTES = 20 * 1024;
/** Bytes of it kept for the message count and the cursor of the next page. */
const PAGE_NOTES_BYTES = 250;
/** Bytes of the summary for the original request, the last message and the title. */
const MAX_REQUEST_BYTES = 350;
const MAX_ANSWER_BYTES = 600;
const MAX_TITLE_BYTES = 120;
/** Changed files listed at most. */
const MAX_LISTED_FILES = 200;
/** Characters kept of one file diff. */
const MAX_DIFF_CHARS = 40_000;

/**
 * The thread id in a funny link (`…/threads/<id>`, `/scratch/<id>`, the grid's
 * `…/threads?thread=<id>`) or a bare id.
 */
export function parseThreadRef(ref: string): string {
  const trimmed = ref.trim();
  const match =
    trimmed.match(/\/(?:threads|scratch)\/([^/?#\s]+)/) ?? trimmed.match(/[?&]thread=([^&#\s]+)/);
  return match ? decodeURIComponent(match[1]) : trimmed;
}

function textResult(text: string): AgentToolResult {
  return { content: [{ type: 'text', text }] };
}

function errorResult(text: string): AgentToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

type OwnThread = RuntimeThreadRecord;

/** The thread `ref` names, when it belongs to `userId`; an error text otherwise. */
async function ownThread(
  ref: string,
  userId: string,
): Promise<{ ok: true; thread: OwnThread } | { ok: false; error: string }> {
  const threadId = parseThreadRef(ref);
  if (!threadId) return { ok: false, error: 'Give a thread id or a funny thread link.' };
  try {
    const result = await requireThread(threadId, userId);
    // Not found and not yours read the same, so an id says nothing about other users.
    if (result.isErr()) return { ok: false, error: `Thread ${threadId} was not found.` };
    return { ok: true, thread: result.value };
  } catch (error) {
    log.warn('Agent thread read failed', {
      namespace: 'agent-thread-tools',
      threadId,
      error: String(error),
    });
    return { ok: false, error: `Could not read thread ${threadId}.` };
  }
}

/** A title may hold the whole first prompt, line breaks included. */
function titleLine(title: string): string {
  const line = title.replace(/\s+/g, ' ').trim();
  const shown = firstBytes(line, MAX_TITLE_BYTES);
  return shown === line ? line : `${shown}…`;
}

function describeThread(thread: OwnThread): string {
  const fields: Array<[string, string | null | undefined]> = [
    ['id', thread.id],
    ['link', threadLinkPath(thread.id)],
    ['title', thread.title && titleLine(thread.title)],
    ['status', thread.status],
    ['project', thread.projectId || '(scratch)'],
    ['mode', thread.mode],
    ['branch', thread.branch],
    ['base branch', thread.baseBranch],
    ['provider', thread.provider],
    ['model', thread.model],
  ];
  return fields.flatMap(([key, value]) => (value ? [`${key}: ${value}`] : [])).join('\n');
}

/** The thread's queued messages, or that they could not be read; empty when there are none. */
async function readQueue(threadId: string): Promise<string> {
  try {
    const { messageQueue } = getServices();
    const [items, next] = await Promise.all([
      messageQueue.listQueue(threadId),
      messageQueue.peek(threadId),
    ]);
    return describeQueue(queueRowsSchema.parse(items), next?.queuePaused === true);
  } catch (error) {
    log.warn('Thread queue read failed', {
      namespace: 'agent-thread-tools',
      threadId,
      error: String(error),
    });
    return 'queued messages: could not be read; the thread may have some.';
  }
}

/** The start of `text`, and a note naming `file` when the rest is only there. */
function excerpt(label: string, text: string | null, max: number, file: string): string {
  if (!text) return `${label}: (none)`;
  const shown = firstBytes(text, max);
  if (shown === text) return `${label}:\n${text}`;
  const size = `first ${formatSize(byteLength(shown))} of ${formatSize(byteLength(text))}`;
  return `${label} (TRUNCATED, ${size}; the rest is in ${file}):\n${shown}…`;
}

/** The default answer: what the thread is about, and where all of it can be searched. */
function describeSnapshot(thread: OwnThread, snapshot: ThreadSnapshot, queue: string): string {
  const { messages, full } = snapshot;
  const missing = snapshot.missingFrom
    ? ` (INCOMPLETE: the thread has ${snapshot.missingFrom})`
    : '';
  return [
    `${describeThread(thread)}\n` +
      `messages: ${snapshot.messageCount}${missing}, tool calls: ${snapshot.toolCallCount}\n` +
      `snapshot taken: ${snapshot.takenAt}`,
    excerpt('original request', snapshot.request, MAX_REQUEST_BYTES, 'messages.md'),
    excerpt("agent's last message", snapshot.answer, MAX_ANSWER_BYTES, 'messages.md'),
    queue,
    `The whole thread, on this machine for ${THREAD_READ_TTL_HOURS} hours:\n` +
      `- ${messages.path} (${formatSize(messages.bytes)}): the text, tools as counts\n` +
      `- ${full.path} (${formatSize(full.bytes)}): with every tool call and its output`,
    'Search these files with grep (each message starts with "=== [time] role"); do not read ' +
      'them whole.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** How to get the messages before a page; empty when `oldest` starts the thread. */
function olderMessagesNote(oldest: PageMessage | undefined, left: number, more: boolean): string {
  if (!oldest || (left === 0 && !more)) return '';
  const why = left > 0 ? ` (${left} of this page did not fit)` : '';
  return `Older messages remain${why}: call again with before="${oldest.timestamp}".`;
}

/**
 * One page of the conversation, at most `MAX_PAGE_BYTES` with `note` and the
 * thread's data; the queue comes whole, on top of that.
 */
async function readPage(
  thread: OwnThread,
  args: { limit?: number; before?: string },
  queue: string,
  note?: string,
): Promise<string> {
  const page = await getThreadMessages({
    threadId: thread.id,
    limit: args.limit ?? DEFAULT_MESSAGE_LIMIT,
    cursor: args.before,
    direction: 'before',
  });
  const messages = pageMessagesSchema.parse(page.messages ?? []);
  const head = [describeThread(thread), note].filter(Boolean).join('\n\n');
  const { text, shown } = transcriptPage(
    messages,
    MAX_PAGE_BYTES - byteLength(head) - PAGE_NOTES_BYTES,
  );
  const count = `messages: ${shown.length}${page.total !== undefined ? ` of ${page.total}` : ''}`;
  const older = olderMessagesNote(shown[0], messages.length - shown.length, page.hasMore);
  return [head, queue, count, text, older].filter(Boolean).join('\n\n');
}

/**
 * The files are written by this runner, and the agent that calls runs on the
 * same machine: funny's MCP listener answers on loopback only, a sandbox's own
 * runner included. When they cannot be written, the answer is a page.
 */
async function readWholeThread(thread: OwnThread, userId: string, queue: string): Promise<string> {
  const snapshot = await writeThreadSnapshot(userId, thread.id);
  if (snapshot.isOk()) return describeSnapshot(thread, snapshot.value, queue);
  log.warn('Thread snapshot failed; answering with a page', {
    namespace: 'agent-thread-tools',
    threadId: thread.id,
    error: snapshot.error,
  });
  return readPage(
    thread,
    {},
    queue,
    'The files with the whole thread could not be written; these are its latest messages.',
  );
}

function readThreadTool(userId: string): AgentToolDefinition {
  return {
    name: 'funny_read_thread',
    description:
      "Read one of YOUR threads' conversation by id or funny link (…/threads/<id>). By " +
      'default a short summary (title, status, branch, the original request and the ' +
      "agent's last message, cut when long) and the paths of two files with the WHOLE " +
      'thread, written again at each call: messages.md (the text) and full.md (with the ' +
      'tool calls and their output). Search the files with grep; do not read them whole. ' +
      'Pass `limit` or `before` to get a page of messages here instead (oldest first, ' +
      'the LATEST ones without `before`), without files. Both also list the messages in ' +
      "the thread's queue, which its agent has not received yet (id, who queued each one, " +
      'whole text); funny_remove_queued_message takes one out.',
    schema: {
      thread: z.string().min(1).describe('Thread id, or a funny thread URL.'),
      limit: z
        .number()
        .int()
        .positive()
        .max(MAX_MESSAGE_LIMIT)
        .optional()
        .describe(
          `Return a page of at most this many messages (max ${MAX_MESSAGE_LIMIT}; ` +
            `${DEFAULT_MESSAGE_LIMIT} with \`before\` alone) and about ` +
            `${MAX_PAGE_BYTES / 1024} KB, instead of the summary.`,
        ),
      before: z
        .string()
        .optional()
        .describe('Cursor from a previous page: return the messages older than it.'),
    },
    run: async (args) => {
      const found = await ownThread(args.thread, userId);
      if (!found.ok) return errorResult(found.error);
      const paged = args.limit !== undefined || args.before !== undefined;
      const queue = await readQueue(found.thread.id);
      return textResult(
        paged
          ? await readPage(found.thread, args, queue)
          : await readWholeThread(found.thread, userId, queue),
      );
    },
  };
}

/** One file's diff in the checkout `cwd`; the path is confined to the checkout first. */
async function fileDiffResult(
  cwd: string,
  path: string,
  staged: boolean,
): Promise<AgentToolResult> {
  const safePath = resolveRepoRelativePath(cwd, path);
  if (safePath.isErr()) return errorResult(`Invalid path: ${path}`);
  const diff = await getSingleFileDiff(cwd, safePath.value, staged);
  if (diff.isErr()) return errorResult(diff.error.message);
  return textResult(
    diff.value.trim()
      ? truncate(diff.value, MAX_DIFF_CHARS)
      : `No ${staged ? 'staged ' : ''}changes in ${safePath.value}.`,
  );
}

/** The checkout's git state against the thread's base branch, or why it cannot be read. */
async function gitStateText(cwd: string, thread: OwnThread): Promise<string> {
  const status = await getStatusSummary(cwd, thread.baseBranch ?? undefined);
  if (status.isErr()) return `git state unavailable: ${status.error.message}`;
  const s = status.value;
  return [
    `git state: ${deriveGitSyncState(s)}`,
    `dirty files: ${s.dirtyFileCount}, +${s.linesAdded} −${s.linesDeleted}`,
    `unpushed commits: ${s.unpushedCommitCount}, unpulled: ${s.unpulledCommitCount}`,
    `remote branch: ${s.hasRemoteBranch ? 'yes' : 'no'}, merged into base: ${s.isMergedIntoBase ? 'yes' : 'no'}`,
  ].join('\n');
}

/** One changed file's line: staged mark, status, path and line counts. */
function describeChangedFile(f: {
  staged?: boolean;
  status: string;
  path: string;
  additions?: number;
  deletions?: number;
}): string {
  const counts = f.additions !== undefined ? ` (+${f.additions} −${f.deletions ?? 0})` : '';
  return `${f.staged ? 'S' : ' '} ${f.status.padEnd(9)} ${f.path}${counts}`;
}

/** The changed files of the working tree in `cwd`, as the parts of the tool's answer. */
async function changedFilesParts(cwd: string): Promise<string[]> {
  const summary = await getDiffSummary(cwd, { maxFiles: MAX_LISTED_FILES });
  if (summary.isErr()) return [`changed files unavailable: ${summary.error.message}`];
  if (summary.value.files.length === 0) return ['No uncommitted changes.'];
  const files = summary.value.files.map(describeChangedFile);
  const shown = summary.value.truncated ? `, first ${files.length}` : '';
  return [
    `changed files (${summary.value.total}${shown}; S = staged):\n` + files.join('\n'),
    'Pass `path` to see one file’s diff.',
  ];
}

function threadChangesTool(userId: string): AgentToolDefinition {
  return {
    name: 'funny_thread_changes',
    description:
      "What one of YOUR threads' review panel shows, by id or funny link: its git state " +
      '(dirty, unpushed, merged…), the changed files of its working tree with line ' +
      'counts, and — with `path` — that file’s diff.',
    schema: {
      thread: z.string().min(1).describe('Thread id, or a funny thread URL.'),
      path: z
        .string()
        .optional()
        .describe("A changed file's path (relative to the checkout) to show its diff."),
      staged: z.boolean().optional().describe('With `path`: the staged diff instead.'),
    },
    run: async (args) => {
      const found = await ownThread(args.thread, userId);
      if (!found.ok) return errorResult(found.error);
      const thread = found.thread;
      if (!canDoGitOps(thread)) return errorResult('A scratch thread has no git changes.');

      const cwdResult = await ensureThreadCwd(found.thread, userId);
      if (cwdResult.isErr()) return errorResult(cwdResult.error.message);
      const cwd = cwdResult.value;

      if (args.path) return fileDiffResult(cwd, args.path, args.staged ?? false);

      const parts = [describeThread(found.thread), `checkout: ${cwd}`];
      parts.push(await gitStateText(cwd, thread));
      parts.push(...(await changedFilesParts(cwd)));
      return textResult(parts.join('\n\n'));
    },
  };
}

/** `funny_send_to_thread`: the server decides every refusal from the stored threads. */
function sendToThreadTool(ctx: AgentToolContext, request: RemoteDataRequest): AgentToolDefinition {
  return {
    name: 'funny_send_to_thread',
    description:
      "Send a message to ANOTHER of your owner's threads, by id or funny link " +
      '(…/threads/<id>), to ask its agent to do something. By default the message ' +
      'is HELD in that thread until your owner sends or discards it; a thread your ' +
      'owner set to take messages directly receives it at once, and so do a thread ' +
      'you started with funny_spawn_thread and the thread that started you. ' +
      'Delivered, it starts ' +
      'a turn there (or waits for the running one, see `mode`) under that thread’s own ' +
      'model and permissions, and is shown as sent by this thread. The result says ' +
      'what happened. It does not wait for an answer: read the thread later with funny_read_thread. Only your owner’s own ' +
      'threads can receive one; how long a chain of messages between ' +
      'threads may get is a limit your owner sets.',
    schema: {
      thread: z.string().min(1).describe('Thread id, or a funny thread URL.'),
      message: z
        .string()
        .min(1)
        .max(THREAD_MESSAGE_LIMIT_RANGES.length.max)
        .describe('What you ask the other thread to do, with the context it needs.'),
      mode: z
        .enum(THREAD_MESSAGE_MODES)
        .optional()
        .describe(
          'If its agent is in the middle of a turn: "queue" (default) waits for the turn to ' +
            'end; "steer" redirects the turn with your message, in the same session; ' +
            '"interrupt" stops the turn and starts one with your message, ending the ' +
            'subagents and background tasks it runs. Use the last two only for what cannot ' +
            'wait, and only with a thread you started with funny_spawn_thread or the one ' +
            'that started you. A question to its user is never answered.',
        ),
    },
    run: async (args) => {
      const mode: ThreadMessageMode = args.mode ?? 'queue';
      let response: any;
      try {
        // The sender is this thread (from the grant) and the depth comes from
        // the running turn; nothing the model sends can replace either.
        response = await request('data:send_to_thread', {
          threadId: ctx.threadId,
          target: args.thread,
          content: args.message,
          chainDepth: turnChainDepth(ctx.threadId) + 1,
          mode,
        });
      } catch (error) {
        log.warn('funny_send_to_thread failed', {
          namespace: 'agent-thread-tools',
          threadId: ctx.threadId,
          error: String(error),
        });
        return errorResult('Could not send the message.');
      }
      log.info('funny_send_to_thread', {
        namespace: 'agent-thread-tools',
        threadId: ctx.threadId,
        refused: !!response?.error,
        state: String(response?.state ?? ''),
        mode,
        outcome: String(response?.outcome?.kind ?? ''),
      });
      if (!response || response.error) {
        return errorResult(
          isString(response?.message) ? response.message : 'Could not send the message.',
        );
      }
      const to = String(response.toThreadId ?? args.thread);
      return textResult(describeThreadMessage(to, mode, response));
    },
  };
}

/** The stages an agent may move a thread to: only a person archives one. */
const SETTABLE_STAGES: readonly string[] = AGENT_THREAD_STAGES;

/**
 * `funny_thread_set_stage`: the server takes the owner from this thread's row,
 * refuses another user's, an archived, read-only or external thread, and moves
 * the target through the kanban's writer.
 */
function setStageTool(ctx: AgentToolContext, request: RemoteDataRequest): AgentToolDefinition {
  return {
    name: 'funny_thread_set_stage',
    description:
      "Move one of your owner's threads (this one or another, by id or funny link " +
      `…/threads/<id>) to a kanban stage: ${SETTABLE_STAGES.join(', ')}. Use "done" ` +
      'for finished/ready threads. The ' +
      'board updates at once and the move is recorded in the thread’s stage history. ' +
      'An agent cannot archive a thread, nor move an archived, read-only or external one.',
    schema: {
      thread: z.string().min(1).describe('Thread id, or a funny thread URL.'),
      stage: z
        .string()
        .min(1)
        .describe(
          `The new stage: ${SETTABLE_STAGES.join(', ')}. Prefer "done" for completed threads.`,
        ),
    },
    run: async (args) => {
      const stage = args.stage.trim();
      const refusal = stageRefusal(stage);
      if (refusal) return errorResult(refusal);
      // The sender is this thread (from the grant); the server takes the owner
      // from its row, never from anything the model sends.
      const response = await askServer(ctx, 'funny_thread_set_stage', () =>
        request('data:set_thread_stage', {
          threadId: ctx.threadId,
          target: parseThreadRef(args.thread),
          stage,
        }),
      );
      if (!response || response.error) {
        return errorResult(
          isString(response?.message) ? response.message : 'Could not move the thread.',
        );
      }
      return textResult(describeStageMove(response, args.thread, stage));
    },
  };
}

/** Why the agent may not move a thread to `stage`, or null when it may. */
function stageRefusal(stage: string): string | null {
  if (SETTABLE_STAGES.includes(stage)) return null;
  return `Unknown stage "${stage}". Use one of: ${SETTABLE_STAGES.join(', ')}.`;
}

/** The server's answer to a tool's request, or null when the request failed. */
async function askServer(
  ctx: AgentToolContext,
  tool: string,
  ask: () => Promise<any>,
): Promise<any> {
  const fields = { namespace: 'agent-thread-tools', threadId: ctx.threadId, tool };
  try {
    const response = await ask();
    log.info('Thread tool answered', { ...fields, refused: !!response?.error });
    return response;
  } catch (error) {
    log.warn('Thread tool request failed', { ...fields, error: String(error) });
    return null;
  }
}

/** A thread's id, with its title when it has one. */
function namedThread(id: string, title: string | undefined): string {
  const line = title ? titleLine(title) : '';
  return line ? `${id} "${line}"` : id;
}

/** The text naming the thread and its old and new stage. */
function describeStageMove(response: any, ref: string, stage: string): string {
  const id = String(response.threadId ?? ref);
  const named = `Thread ${namedThread(id, response.title)}`;
  const to = String(response.toStage ?? stage);
  if (response.changed === false) return `${named} is already in stage ${to}; nothing changed.`;
  return `${named} moved from stage ${String(response.fromStage || '(none)')} to ${to}.`;
}

/**
 * `funny_remove_queued_message`: the server takes the owner from this thread's
 * row, refuses the threads `funny_thread_set_stage` refuses, and removes the
 * message unless the agent already received it.
 */
function removeQueuedMessageTool(
  ctx: AgentToolContext,
  request: RemoteDataRequest,
): AgentToolDefinition {
  return {
    name: 'funny_remove_queued_message',
    description:
      "Remove ONE message from the queue of one of your owner's threads, so that its agent " +
      'never receives it. funny_read_thread lists the queued messages and their ids. The ' +
      'answer gives the removed text; there is no undo. A message may have been written by ' +
      'your owner: remove one only when the task calls for it, and say which one you ' +
      'removed. An archived, read-only or external thread is refused.',
    schema: {
      thread: z.string().min(1).describe('Thread id, or a funny thread URL.'),
      messageId: z
        .string()
        .min(1)
        .describe('The id of the queued message, as funny_read_thread prints it.'),
    },
    run: async (args) => {
      const response = await askServer(ctx, 'funny_remove_queued_message', () =>
        request('data:remove_queued_message', {
          threadId: ctx.threadId,
          target: parseThreadRef(args.thread),
          messageId: args.messageId.trim(),
        }),
      );
      if (!response || response.error) {
        return errorResult(
          isString(response?.message)
            ? response.message
            : 'Could not confirm the removal. Read the thread again to see its queue.',
        );
      }
      return textResult(describeRemoval(response, args.thread));
    },
  };
}

/** What was removed, whole, so that it can be sent again. */
function describeRemoval(response: any, ref: string): string {
  const thread = namedThread(String(response.threadId ?? ref), response.title);
  const images = Number(response.imageCount ?? 0);
  const lost = images > 0 ? ` Its ${imageCountText(images)} went with it.` : '';
  return (
    `Removed from the queue of thread ${thread}; ${Number(response.queuedCount ?? 0)} still ` +
    `queued.${lost} The removed text:\n\n${String(response.content ?? '')}`
  );
}

/** The thread tools, bound to one spawn's user and thread (from the grant, never the model). */
export function threadToolDefinitions(
  ctx: AgentToolContext,
  request: RemoteDataRequest = sendRemoteData,
): AgentToolDefinition[] {
  return [
    readThreadTool(ctx.userId),
    threadChangesTool(ctx.userId),
    sendToThreadTool(ctx, request),
    setStageTool(ctx, request),
    removeQueuedMessageTool(ctx, request),
  ];
}

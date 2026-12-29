/**
 * A whole thread written to two files for the agent that reads it with
 * `funny_read_thread`, so the conversation does not have to cross its context:
 * `messages.md` (the text, tool calls as counts) and `full.md` (every tool
 * call with its input and output).
 *
 * They are written to `<data dir>/thread-reads/<userId>/<threadId>/`, outside
 * every checkout. Commands and their output may hold secrets, so the folders
 * are 0700, the files 0600, and `sweepThreadReads` (`capture-retention.ts`)
 * removes them a day after they were written. The commands of a read-only
 * thread cannot read funny's data folder.
 *
 * The caller checks who owns the thread; this module only checks that the ids
 * make a safe path.
 */
import { randomUUID } from 'node:crypto';
import { open, rename, rm, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';

import { errorMessage } from '@funny/shared/errors';
import { ResultAsync } from 'neverthrow';

import { DATA_DIR } from '../lib/data-dir.js';
import { ensurePrivateDirectory } from '../lib/private-directory.js';
import { getThreadMessages } from './thread-manager.js';
import {
  answerText,
  byteLength,
  describeWithCalls,
  MessagesOnly,
  pageMessagesSchema,
  requestText,
  type PageMessage,
} from './thread-transcript.js';

/** Hours a snapshot is kept after it was written. */
export const THREAD_READ_TTL_HOURS = 24;

/** Messages asked for at once; they come with their tool outputs, so never the whole thread. */
const PAGE_SIZE = 50;
const SAFE_PATH_SEGMENT = /^[A-Za-z0-9_-]{1,128}$/;

export function threadReadsRoot(): string {
  return join(DATA_DIR, 'thread-reads');
}

interface SnapshotFile {
  path: string;
  bytes: number;
}

export interface ThreadSnapshot {
  /** When the reading ended (ISO). */
  takenAt: string;
  /** Messages in the files. */
  messageCount: number;
  toolCallCount: number;
  /** Messages the server counts, when it is more than the files hold. */
  missingFrom?: number;
  /** The user's first request, whole. */
  request: string | null;
  /** The agent's last message with text, whole. */
  answer: string | null;
  messages: SnapshotFile;
  full: SnapshotFile;
}

/** Create the thread's folder, each level private; throws when one cannot be trusted. */
function snapshotDir(userId: string, threadId: string): string {
  if (!SAFE_PATH_SEGMENT.test(userId) || !SAFE_PATH_SEGMENT.test(threadId)) {
    throw new Error('the ids do not make a safe path');
  }
  const root = threadReadsRoot();
  let dir = root;
  for (const level of [root, join(root, userId), join(root, userId, threadId)]) {
    const ready = ensurePrivateDirectory(level);
    if (ready.isErr()) throw new Error(ready.error);
    dir = level;
  }
  return dir;
}

/**
 * Every message of the thread, oldest first, page by page; returns the server's
 * count. A page starts just before the last timestamp read, and what was read
 * is skipped: the cursor alone would lose the messages written in that instant.
 */
async function* readAll(threadId: string): AsyncGenerator<PageMessage[], number | undefined> {
  const seen = new Set<string>();
  let last: string | undefined;
  let overlap = true;
  for (;;) {
    const page = await getThreadMessages({
      threadId,
      limit: PAGE_SIZE,
      // An ISO timestamp without its last character sorts right before it.
      cursor: overlap ? last?.slice(0, -1) : last,
      direction: 'after',
    });
    const messages = pageMessagesSchema.parse(page.messages ?? []);
    const fresh = messages.filter((m) => !seen.has(m.id));
    for (const message of fresh) seen.add(message.id);
    if (fresh.length > 0) yield fresh;
    if (!page.hasMoreAfter || messages.length === 0) return page.total;
    // More messages in one instant than a page holds: go past it.
    overlap = fresh.length > 0;
    last = messages[messages.length - 1].timestamp;
  }
}

/** A file written beside its final name, which it takes only once whole. */
async function openDraft(path: string) {
  const draft = `${path}.${randomUUID()}.tmp`;
  const handle: FileHandle = await open(draft, 'wx', 0o600);
  let bytes = 0;
  return {
    async append(text: string): Promise<void> {
      if (!text) return;
      await handle.appendFile(text, 'utf8');
      bytes += byteLength(text);
    },
    async publish(): Promise<SnapshotFile> {
      await handle.close();
      await rename(draft, path);
      return { path, bytes };
    },
    async discard(): Promise<void> {
      await handle.close().catch(() => {});
      await rm(draft, { force: true });
    },
  };
}

type Draft = Awaited<ReturnType<typeof openDraft>>;

/** What the reading found out about the thread, beside the files. */
type ThreadFacts = Omit<ThreadSnapshot, 'takenAt' | 'messages' | 'full'>;

/** Append every message to both drafts, a page at a time. */
async function writeAll(threadId: string, text: Draft, full: Draft): Promise<ThreadFacts> {
  const textOnly = new MessagesOnly();
  const facts: ThreadFacts = { messageCount: 0, toolCallCount: 0, request: null, answer: null };
  const pages = readAll(threadId);
  let next = await pages.next();
  while (!next.done) {
    const page = next.value;
    for (const message of page) {
      facts.messageCount++;
      facts.toolCallCount += message.toolCalls?.length ?? 0;
      facts.request ??= requestText(message);
      facts.answer = answerText(message) ?? facts.answer;
    }
    await text.append(page.map((m) => textOnly.add(m)).join(''));
    await full.append(page.map(describeWithCalls).join(''));
    next = await pages.next();
  }
  await text.append(textOnly.flush());
  const total = next.value ?? 0;
  return total > facts.messageCount ? { ...facts, missingFrom: total } : facts;
}

async function takeSnapshot(userId: string, threadId: string): Promise<ThreadSnapshot> {
  const dir = snapshotDir(userId, threadId);
  const drafts: Draft[] = [];
  try {
    const text = await openDraft(join(dir, 'messages.md'));
    drafts.push(text);
    const full = await openDraft(join(dir, 'full.md'));
    drafts.push(full);
    const facts = await writeAll(threadId, text, full);
    return {
      ...facts,
      takenAt: new Date().toISOString(),
      messages: await text.publish(),
      full: await full.publish(),
    };
  } catch (error) {
    await Promise.all(drafts.map((draft) => draft.discard()));
    throw error;
  }
}

/** Write the thread's files again, from what the server holds now. */
export function writeThreadSnapshot(
  userId: string,
  threadId: string,
): ResultAsync<ThreadSnapshot, string> {
  return ResultAsync.fromPromise(takeSnapshot(userId, threadId), errorMessage);
}

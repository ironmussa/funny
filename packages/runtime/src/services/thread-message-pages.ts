/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: module
 * @domain layer: application
 *
 * Read a thread's messages in pages (`data:get_thread_messages`), oldest
 * first, instead of loading the whole history in one answer: a long thread's
 * messages and tool calls are tens of megabytes, held at once on the server
 * and on the runner.
 */

import { isString } from '../lib/value-guards.js';
import type { IThreadRepository } from './server-interfaces.js';
import * as tm from './thread-manager.js';

/** Where pages are read from: the thread manager unless a caller injects its own. */
type MessagePager = Pick<IThreadRepository, 'getThreadMessages'>;

/** Messages per `data:get_thread_messages` page. */
export const THREAD_MESSAGE_PAGE_SIZE = 100;

/**
 * Call `onPage` with each page of the thread's messages, oldest first. With
 * `afterTimestamp`, only the messages newer than it. Pages follow the message
 * timestamps (the order every message list uses).
 */
export async function forEachThreadMessagePage(
  threadId: string,
  onPage: (messages: any[]) => void,
  opts: { afterTimestamp?: string; pageSize?: number; source?: MessagePager } = {},
): Promise<void> {
  const source: MessagePager = opts.source ?? tm;
  const limit = opts.pageSize ?? THREAD_MESSAGE_PAGE_SIZE;
  let cursor = opts.afterTimestamp;
  for (;;) {
    const page = await source.getThreadMessages({ threadId, cursor, limit, direction: 'after' });
    if (page.messages.length === 0) return;
    onPage(page.messages);
    const last = page.messages.at(-1)?.timestamp;
    if (!page.hasMoreAfter || !isString(last) || last === cursor) return;
    cursor = last;
  }
}

/** `searchMessages`: content search within one thread, with a snippet per match. */

import { eq, and, asc, sql, type SQL } from 'drizzle-orm';

import type { MessageSearchResult } from '../../contracts/threads.js';
import { findTextSearchMatches, includesSearchText } from '../../lib/text-search.js';
import type { RepoDeps } from '../deps.js';

/** The text around a match: 40 characters before, 60 after, on one line. */
function snippetAround(content: string, match: { start: number; end: number }): string {
  const start = Math.max(0, match.start - 40);
  const end = Math.min(content.length, match.end + 60);
  let snippet = content.slice(start, end).replace(/\n/g, ' ');
  if (start > 0) snippet = '…' + snippet;
  if (end < content.length) snippet = snippet + '…';
  return snippet;
}

/** Messages read per round trip of the scan. */
const SCAN_PAGE_SIZE = 500;

interface SearchRow {
  id: string;
  role: string;
  content: string;
  timestamp: string;
}

/**
 * The thread's messages that pass `filter`, a page at a time in
 * `(timestamp, id)` order (keyset paging), so the scan stops as soon as the
 * caller has its matches and never holds the whole thread.
 */
async function* scanThreadMessages(
  deps: RepoDeps,
  threadId: string,
  filter: SQL | undefined,
): AsyncGenerator<SearchRow> {
  const { db, schema, dbAll } = deps;
  const { id, timestamp } = schema.messages;
  let after: SQL | undefined;
  for (;;) {
    const rows = await dbAll(
      db
        .select({
          id: schema.messages.id,
          role: schema.messages.role,
          content: schema.messages.content,
          timestamp: schema.messages.timestamp,
        })
        .from(schema.messages)
        .where(and(eq(schema.messages.threadId, threadId), filter, after))
        .orderBy(asc(timestamp), asc(id))
        .limit(SCAN_PAGE_SIZE),
    );
    yield* rows;
    if (rows.length < SCAN_PAGE_SIZE) return;
    const last = rows[rows.length - 1]!;
    after = sql`(${timestamp} > ${last.timestamp} or (${timestamp} = ${last.timestamp} and ${id} > ${last.id}))`;
  }
}

/** Search messages within a thread by content substring.
 *  Returns matching message IDs, roles, timestamps, the number of occurrences
 *  and a snippet around the first one; never the content itself, which can be
 *  large.
 *
 *  A case-sensitive search filters in SQL. SQL has no portable
 *  Unicode-diacritic-insensitive collation, so a case-insensitive one is
 *  checked here; a caller that has a dialect-aware pre-filter (a superset of
 *  the matches) passes it as `prefilter`. */
export async function searchMessages(
  deps: RepoDeps,
  opts: {
    threadId: string;
    query: string;
    limit?: number;
    caseSensitive?: boolean;
    prefilter?: SQL;
  },
): Promise<MessageSearchResult[]> {
  const { threadId, query, limit = 100, caseSensitive = false } = opts;
  // Escape the LIKE wildcards (`%`, `_`) AND the escape char itself so a query
  // like `apply_patch` matches a literal underscore instead of "any char".
  // The matching `ESCAPE '\'` clause is REQUIRED — without it the backslash is
  // treated as a literal, so `apply\_patch` would never match `apply_patch`.
  const safeQuery = query.replace(/[\\%_]/g, (ch) => `\\${ch}`);
  const filter = caseSensitive
    ? sql`${deps.schema.messages.content} like ${`%${safeQuery}%`} escape '\\'`
    : opts.prefilter;

  const results: MessageSearchResult[] = [];
  for await (const row of scanThreadMessages(deps, threadId, filter)) {
    if (!includesSearchText(row.content, query, caseSensitive)) continue;
    // The count the search bar steps through until the rendered message
    // reports its real marks. Whole-string folding (`includesSearchText`) and
    // per-character folding (`findTextSearchMatches`) can disagree on rare
    // input, so a match may count 0: the client skips it.
    const matches = findTextSearchMatches(row.content, query, caseSensitive);
    results.push({
      messageId: row.id,
      role: row.role,
      timestamp: row.timestamp,
      matchCount: matches.length,
      snippet: snippetAround(row.content, matches[0] ?? { start: 0, end: 0 }),
    });
    if (results.length >= limit) break;
  }
  return results;
}

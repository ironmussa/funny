/**
 * Thread content search backed by the server's database.
 * Supports FTS5 (SQLite), tsvector (PostgreSQL), and LIKE fallback.
 */

import { errorMessage } from '@funny/shared/errors';
import {
  findTextSearchMatches,
  includesSearchText,
  normalizeSearchText,
} from '@funny/shared/lib/text-search';
import { threadListColumns, type ThreadListRow } from '@funny/shared/repositories';
import { eq, and, asc, desc, gt, inArray, isNull, notInArray, or } from 'drizzle-orm';
import { sql, type SQL } from 'drizzle-orm';
import { ResultAsync } from 'neverthrow';

import { db, dbAll, dbDialect, dbRun, schema } from '../db/index.js';
import { log } from '../lib/logger.js';

function escapeLike(value: string): string {
  // Escape the LIKE wildcards (`%`, `_`) and the escape char itself. Must be
  // paired with an `ESCAPE '\'` clause on the LIKE, otherwise the backslash is
  // taken literally and `apply_patch` would never match.
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

const isAscii = (text: string) => Array.from(text).every((ch) => ch.charCodeAt(0) < 0x80);

/**
 * Bracket-class body matching any non-ASCII character. (NUL is excluded
 * because SQL text parameters cannot carry it.)
 *
 * Keep this class to ONE range. SQLite's GLOB tests every character of the
 * content against every entry of the class, so the exact class of characters
 * that fold onto ASCII (361 ranges) made the pre-filter ~250x slower than this
 * one while discarding only ~10% more rows, and a search over a large database
 * blocked the server's event loop for minutes.
 */
const NON_ASCII_CLASS = '^\u0001-\u007F';

type TextColumn = typeof schema.messages.content | typeof schema.threads.title;

/** `column` holds at least one character of the bracket class `[body]`. */
function columnHasCharIn(column: TextColumn, body: string): SQL {
  return dbDialect === 'pg'
    ? sql`${column} ~ ${`[${body}]`}`
    : sql`${column} glob ${`*[${body}]*`}`;
}

/**
 * SQL pre-filter for a case- and diacritic-insensitive content search
 * (issue #191). SQL has no portable Unicode-folding collation, so the exact
 * comparison stays in JS (`includesSearchText`); this narrows the rows to a
 * superset of the matches so the database, not the server, discards the rest.
 *
 * - The folded query is ASCII (the common case, including `niña` → `nina`):
 *   in an all-ASCII message, folding only lowercases, so `lower(content) LIKE`
 *   decides; a message with any non-ASCII character (which may fold onto
 *   ASCII, like `ñ` → `n`, or be erased, like a combining mark) is left to
 *   the JS check.
 * - Otherwise a match needs at least one non-ASCII character.
 */
export function contentPrefilter(query: string): SQL {
  return textPrefilter(schema.messages.content, query);
}

function textPrefilter(column: TextColumn, query: string): SQL {
  const folded = normalizeSearchText(query.trim());
  if (!folded) return sql`1 = 1`;
  if (!isAscii(folded)) return columnHasCharIn(column, NON_ASCII_CLASS);
  const pattern = `%${escapeLike(folded)}%`;
  return sql`(lower(${column}) like ${pattern} escape '\\' or ${columnHasCharIn(column, NON_ASCII_CLASS)})`;
}

/** Text filter for either search mode; a superset of the JS-checked matches. */
function textFilter(column: TextColumn, query: string, caseSensitive: boolean): SQL {
  return caseSensitive
    ? sql`${column} like ${`%${escapeLike(query)}%`} escape '\\'`
    : textPrefilter(column, query);
}

/**
 * Whether every message had its folded search text when this process last
 * checked: set when {@link backfillMessageSearchText} finishes. From then on
 * every message write adds its row, so the content scan for messages without
 * one is skipped (it reads the whole `messages` table).
 */
let searchTextComplete = false;

/** Tests: search as if the backfill had not run in this process. */
export function forgetSearchTextBackfill(): void {
  searchTextComplete = false;
}

/**
 * The scoped threads' messages whose folded text contains the folded query:
 * exact for a case-insensitive search. Written as `id IN (…)` so the content
 * is read of the matches only. The subquery goes from the scoped threads to
 * their messages to their folded text, and `cross join` holds SQLite to that
 * order: the text of other users' messages is never compared.
 */
function foldedMatch(query: string, scope: readonly SQL[]): SQL {
  const { messages, threads, messageSearchText } = schema;
  const pattern = `%${escapeLike(normalizeSearchText(query.trim()))}%`;
  const matches = and(
    ...scope,
    eq(messages.threadId, threads.id),
    withSearchText(),
    sql`${messageSearchText.text} like ${pattern} escape '\\'`,
  );
  return sql`${messages.id} in (select ${messageSearchText.messageId} from ${threads} cross join ${messages} cross join ${messageSearchText} where ${matches})`;
}

/** Messages without folded text yet that may match: left to the JS check. */
function unfoldedCandidate(query: string): SQL {
  return and(isNull(schema.messageSearchText.messageId), contentPrefilter(query))!;
}

/**
 * Message filter for either search mode; a superset of the JS-checked matches.
 * Case-insensitive: {@link foldedMatch}, plus, until the backfill has run,
 * {@link unfoldedCandidate} (which needs the {@link withSearchText} join).
 */
function contentFilter(query: string, caseSensitive: boolean, scope: readonly SQL[]): SQL {
  if (caseSensitive) return textFilter(schema.messages.content, query, true);
  if (searchTextComplete) return foldedMatch(query, scope);
  return or(foldedMatch(query, scope), unfoldedCandidate(query))!;
}

/** Joins each message's folded search text, which {@link unfoldedCandidate} reads. */
function withSearchText(): SQL {
  return eq(schema.messageSearchText.messageId, schema.messages.id);
}

/** Rows fetched per round trip by the JS-filtered scans below. */
const SCAN_PAGE_SIZE = 500;

interface MessageCursor {
  timestamp: string;
  id: string;
}

/**
 * Reads messages in pages of {@link SCAN_PAGE_SIZE}, ordered by
 * `(timestamp, id)`, so the JS filter can stop early and memory stays bounded.
 * Keyset paging (not OFFSET): a message inserted mid-scan never shifts a page,
 * so no row is read twice or skipped, and each page costs the same.
 * `page(after)` must return rows after the cursor in the given `order`.
 */
async function* scanMessages<T extends MessageCursor>(
  page: (after: SQL | undefined) => Promise<T[]>,
  order: 'asc' | 'desc',
): AsyncGenerator<T> {
  const { timestamp, id } = schema.messages;
  let after: SQL | undefined;
  while (true) {
    const rows = await page(after);
    yield* rows;
    if (rows.length < SCAN_PAGE_SIZE) return;
    const last = rows[rows.length - 1]!;
    after =
      order === 'desc'
        ? sql`(${timestamp} < ${last.timestamp} or (${timestamp} = ${last.timestamp} and ${id} < ${last.id}))`
        : sql`(${timestamp} > ${last.timestamp} or (${timestamp} = ${last.timestamp} and ${id} > ${last.id}))`;
  }
}

function escapeFts5Query(value: string): string {
  return value
    .trim()
    .split(/\s+/)
    .map((t) => `"${t.replace(/"/g, '""')}"`)
    .join(' ');
}

/**
 * Returns true when the query contains characters (like `_`) that FTS
 * tokenizers typically strip, making full-text search unreliable.
 * In those cases we should use LIKE instead.
 */
function needsLikeFallback(query: string): boolean {
  // FTS tokenizers (unicode61 / english) keep only alphanumeric chars.
  // If the query contains connectors or punctuation that are meaningful
  // to the user (e.g. _TOKEN, .env, @scope) FTS won't match reliably.
  return /[_@.#$%^&*+!=<>{}[\]\\|/~`]/.test(query);
}

export async function searchThreadIdsByContent(opts: {
  query: string;
  projectId?: string;
  userId: string;
  caseSensitive?: boolean;
}): Promise<Map<string, string>> {
  const { query, projectId, userId, caseSensitive = false } = opts;
  if (!query.trim()) return new Map();

  // FTS5 / tsvector are inherently case-insensitive (tokens are lowercased).
  // For case-sensitive search, always use the LIKE path which does exact substring matching.
  if (caseSensitive || needsLikeFallback(query)) {
    return await searchViaLike(query, projectId, userId, caseSensitive);
  }

  // Use the index for a fast first pass, then merge a normalized substring
  // search. FTS tokenizers do not fold all diacritics consistently, so the
  // normalized pass is needed for results such as `nina` → `niña`.
  try {
    const indexedResults =
      dbDialect === 'pg'
        ? await searchViaTsvector(query, projectId, userId)
        : await searchViaFts5(query, projectId, userId);
    const normalizedResults = await searchViaLike(query, projectId, userId, false);
    return new Map([...indexedResults, ...normalizedResults]);
  } catch {
    return await searchViaLike(query, projectId, userId, false);
  }
}

/** Most thread rows one search answers with; enough to fill a result list. */
const SEARCH_THREAD_ROWS_LIMIT = 200;

/** The user's threads, in the project when one is given. */
function threadScope(userId: string, projectId: string | undefined): SQL[] {
  const filters: SQL[] = [eq(schema.threads.userId, userId)];
  if (projectId) filters.push(eq(schema.threads.projectId, projectId));
  return filters;
}

/**
 * Up to `limit` of the scoped threads whose title matches, most recent first.
 * The SQL filter is a superset (it cannot fold diacritics), so rows are read
 * in keyset pages and checked here, never all at once.
 */
async function threadsByTitle(
  scope: SQL[],
  query: string,
  caseSensitive: boolean,
  limit: number,
): Promise<ThreadListRow[]> {
  const { createdAt, id } = schema.threads;
  const titleFilter = textFilter(schema.threads.title, query, caseSensitive);
  const found: ThreadListRow[] = [];
  let after: SQL | undefined;
  while (found.length < limit) {
    const rows = await dbAll(
      db
        .select(threadListColumns(schema.threads))
        .from(schema.threads)
        .where(and(...scope, titleFilter, after))
        .orderBy(desc(createdAt), desc(id))
        .limit(SCAN_PAGE_SIZE),
    );
    for (const row of rows) {
      if (includesSearchText(row.title, query, caseSensitive)) found.push(row);
      if (found.length >= limit) break;
    }
    if (rows.length < SCAN_PAGE_SIZE) break;
    const last = rows[rows.length - 1]!;
    after = sql`(${createdAt} < ${last.createdAt} or (${createdAt} = ${last.createdAt} and ${id} < ${last.id}))`;
  }
  return found;
}

/**
 * The user's threads a search matches: by title, or by message content
 * (`contentMatchIds`, from {@link searchThreadIdsByContent}). Title matches
 * come first, then the rest most recent first; at most
 * {@link SEARCH_THREAD_ROWS_LIMIT} rows, read with list columns (no init
 * info). Always scoped to `userId`.
 */
export async function searchThreadRows(opts: {
  query: string;
  projectId?: string;
  userId: string;
  caseSensitive?: boolean;
  contentMatchIds: readonly string[];
}): Promise<ThreadListRow[]> {
  const { projectId, userId, caseSensitive = false } = opts;
  const query = opts.query.trim();
  if (!query) return [];

  const scope = threadScope(userId, projectId);
  const byTitle = await threadsByTitle(scope, query, caseSensitive, SEARCH_THREAD_ROWS_LIMIT);
  const room = SEARCH_THREAD_ROWS_LIMIT - byTitle.length;
  const ids = opts.contentMatchIds.slice(0, SEARCH_THREAD_ROWS_LIMIT * 5);
  if (room <= 0 || ids.length === 0) return byTitle;

  const titleIds = byTitle.map((row) => row.id);
  const byContent = await dbAll(
    db
      .select(threadListColumns(schema.threads))
      .from(schema.threads)
      .where(
        and(
          ...scope,
          inArray(schema.threads.id, ids),
          titleIds.length > 0 ? notInArray(schema.threads.id, titleIds) : undefined,
        ),
      )
      .orderBy(desc(schema.threads.createdAt))
      .limit(room),
  );
  return [...byTitle, ...byContent];
}

/** One matching message returned by {@link searchThreadMessages}. */
export interface ThreadMessageMatch {
  threadId: string;
  threadTitle: string;
  messageId: string;
  role: string;
  author: string | null;
  timestamp: string;
  snippet: string;
}

/**
 * Search a user's messages across ALL their threads, combining any of:
 *   - free-text substring (`query`, in message content)
 *   - `author` substring (matched against `messages.author`)
 *   - a time window (`since` / `until`, ISO-8601 timestamps; inclusive)
 *
 * Always scoped to `userId` (the runner's authenticated owner) — never trust a
 * caller-supplied id. Returns at most `limit` matches, most-recent first.
 *
 * Unlike {@link searchThreadIdsByContent} (one snippet PER thread, for the UI
 * search panel) this returns one row PER matching message, which is what the
 * `funny_search_threads` agent tool surfaces. LIKE-based so the text/author/
 * time filters compose in a single dialect-agnostic query (FTS5/tsvector can't
 * be combined with the structured filters cleanly).
 *
 * At least one positive filter (query/author/since/until) is required; with
 * only the user scope it returns [] rather than the user's entire history.
 */
export async function searchThreadMessages(opts: {
  userId: string;
  query?: string;
  author?: string;
  since?: string;
  until?: string;
  projectId?: string;
  limit?: number;
  caseSensitive?: boolean;
}): Promise<ThreadMessageMatch[]> {
  const { userId, projectId, since, until, limit = 50, caseSensitive = false } = opts;
  const query = opts.query?.trim() ?? '';
  const author = opts.author?.trim() ?? '';

  if (!userId) return [];
  if (!query && !author && !since && !until) return [];

  const scope = threadScope(userId, projectId);
  const filters: SQL[] = [...scope];
  if (query) filters.push(contentFilter(query, caseSensitive, scope));
  if (author) {
    filters.push(sql`${schema.messages.author} like ${`%${escapeLike(author)}%`} escape '\\'`);
  }
  if (since) filters.push(sql`${schema.messages.timestamp} >= ${since}`);
  if (until) filters.push(sql`${schema.messages.timestamp} <= ${until}`);

  const cap = Math.max(1, Math.min(500, Math.trunc(limit) || 50));

  // The SQL filters are a superset of the matches (the exact Unicode-aware
  // comparison happens below), so read newest first in pages and stop at the cap.
  const rows = scanMessages(
    (after) =>
      dbAll(
        db
          .select({
            threadId: schema.messages.threadId,
            threadTitle: schema.threads.title,
            id: schema.messages.id,
            role: schema.messages.role,
            author: schema.messages.author,
            timestamp: schema.messages.timestamp,
            content: schema.messages.content,
          })
          .from(schema.messages)
          .innerJoin(schema.threads, eq(schema.messages.threadId, schema.threads.id))
          .leftJoin(schema.messageSearchText, withSearchText())
          .where(and(...filters, after))
          .orderBy(desc(schema.messages.timestamp), desc(schema.messages.id))
          .limit(SCAN_PAGE_SIZE),
      ),
    'desc',
  );

  const results: ThreadMessageMatch[] = [];
  for await (const row of rows) {
    let snippet: string;
    if (query) {
      if (!includesSearchText(row.content, query, caseSensitive)) continue;
      snippet = snippetAround(row.content, query, caseSensitive);
    } else {
      snippet = row.content.slice(0, 80).replace(/\n/g, ' ');
      if (row.content.length > 80) snippet += '…';
    }
    results.push({
      threadId: row.threadId,
      threadTitle: row.threadTitle,
      messageId: row.id,
      role: row.role,
      author: row.author,
      timestamp: row.timestamp,
      snippet,
    });
    if (results.length >= cap) break;
  }
  return results;
}

// ── SQLite FTS5 ──────────────────────────────────────────────────

async function searchViaFts5(
  query: string,
  projectId: string | undefined,
  userId: string,
): Promise<Map<string, string>> {
  const ftsQuery = escapeFts5Query(query);

  let stmt = sql`
    SELECT m.thread_id AS threadId, snippet(messages_fts, 0, '', '', '…', 30) AS snippet
    FROM messages_fts AS fts
    JOIN messages AS m ON m.rowid = fts.rowid
    JOIN threads AS t ON t.id = m.thread_id
    WHERE fts.content MATCH ${ftsQuery}
  `;

  stmt = sql`${stmt} AND t.user_id = ${userId}`;
  if (projectId) {
    stmt = sql`${stmt} AND t.project_id = ${projectId}`;
  }

  stmt = sql`${stmt} GROUP BY m.thread_id`;

  // SQLite: synchronous .all() on raw SQL is the correct API for FTS5 queries.
  // This is intentionally dialect-specific — guarded by the dbDialect check above.
  const rows = db.all<{ threadId: string; snippet: string }>(stmt);

  const result = new Map<string, string>();
  for (const row of rows) {
    result.set(row.threadId, row.snippet.replace(/\n/g, ' '));
  }
  return result;
}

// ── PostgreSQL tsvector ──────────────────────────────────────────

async function searchViaTsvector(
  query: string,
  projectId: string | undefined,
  userId: string,
): Promise<Map<string, string>> {
  // Build a tsquery from the user input — each word becomes a lexeme joined with &
  const tsQuery = query
    .trim()
    .split(/\s+/)
    .map((t) => `'${t.replace(/'/g, "''")}'`)
    .join(' & ');

  let stmt = sql`
    SELECT m.thread_id AS "threadId",
           ts_headline('english', m.content, to_tsquery('english', ${tsQuery}),
                       'MaxFragments=1, MaxWords=30, MinWords=10') AS snippet
    FROM messages AS m
    JOIN threads AS t ON t.id = m.thread_id
    WHERE m.search_vector @@ to_tsquery('english', ${tsQuery})
  `;

  stmt = sql`${stmt} AND t.user_id = ${userId}`;
  if (projectId) {
    stmt = sql`${stmt} AND t.project_id = ${projectId}`;
  }

  stmt = sql`${stmt} GROUP BY m.thread_id, m.content, m.search_vector`;

  // PostgreSQL: async execute
  // SAFETY: searchViaTsvector runs only when dbDialect is 'pg', where db is a drizzle
  // Postgres database with execute(); AppDatabase types only the SQLite one.
  const rows = await dbAll<{ threadId: string; snippet: string }>((db as any).execute(stmt));

  const result = new Map<string, string>();
  for (const row of rows) {
    result.set(row.threadId, row.snippet.replace(/\n/g, ' '));
  }
  return result;
}

// ── LIKE fallback (dialect-agnostic) ─────────────────────────────

async function searchViaLike(
  query: string,
  projectId: string | undefined,
  userId: string,
  caseSensitive: boolean,
): Promise<Map<string, string>> {
  const trimmed = query.trim();
  const scope = threadScope(userId, projectId);
  const result = new Map<string, string>();

  // Case-insensitive: the folded text decides exactly, so SQL picks each
  // thread's first match and only those are read. The scan below is left with
  // the messages that have no folded text yet, until the backfill has run.
  if (!caseSensitive) {
    for (const row of await firstFoldedMatches(trimmed, scope)) {
      result.set(row.threadId, snippetAround(row.content, trimmed, false));
    }
    if (searchTextComplete) return result;
  }
  const filters: SQL[] = [
    ...scope,
    caseSensitive ? textFilter(schema.messages.content, trimmed, true) : unfoldedCandidate(trimmed),
  ];

  // Oldest first, so each thread's snippet comes from its earliest match.
  const rows = scanMessages(
    (after) =>
      dbAll(
        db
          .select({
            threadId: schema.messages.threadId,
            id: schema.messages.id,
            timestamp: schema.messages.timestamp,
            content: schema.messages.content,
          })
          .from(schema.messages)
          .innerJoin(schema.threads, eq(schema.messages.threadId, schema.threads.id))
          .leftJoin(schema.messageSearchText, withSearchText())
          .where(and(...filters, after))
          .orderBy(schema.messages.timestamp, schema.messages.id)
          .limit(SCAN_PAGE_SIZE),
      ),
    'asc',
  );

  for await (const row of rows) {
    if (result.has(row.threadId)) continue;
    if (!includesSearchText(row.content, trimmed, caseSensitive)) continue;
    result.set(row.threadId, snippetAround(row.content, trimmed, caseSensitive));
  }

  return result;
}

/**
 * Each scoped thread's first message (by time) whose folded text contains the
 * folded query, with its content. Ranked by id in SQL, so a query that matches
 * most messages still reads one content per thread.
 */
async function firstFoldedMatches(
  query: string,
  scope: SQL[],
): Promise<Array<{ threadId: string; content: string }>> {
  const { messages } = schema;
  const ranked = db
    .select({
      id: messages.id,
      rank: sql<number>`row_number() over (partition by ${messages.threadId} order by ${messages.timestamp}, ${messages.id})`.as(
        'rank',
      ),
    })
    .from(messages)
    .innerJoin(schema.threads, eq(messages.threadId, schema.threads.id))
    .where(and(...scope, foldedMatch(query, scope)))
    .as('ranked');
  return dbAll(
    db
      .select({ threadId: messages.threadId, content: messages.content })
      .from(messages)
      .innerJoin(ranked, eq(messages.id, ranked.id))
      .where(eq(ranked.rank, 1)),
  );
}

/** The text around the first match of `query` in `content`, on one line. */
function snippetAround(content: string, query: string, caseSensitive: boolean): string {
  const match = findTextSearchMatches(content, query, caseSensitive)[0];
  if (!match) return content.slice(0, 80).replace(/\n/g, ' ');
  const start = Math.max(0, match.start - 30);
  const end = Math.min(content.length, match.end + 50);
  let snippet = content.slice(start, end).replace(/\n/g, ' ');
  if (start > 0) snippet = '…' + snippet;
  if (end < content.length) snippet = snippet + '…';
  return snippet;
}

// ── Backfill of the folded search text ───────────────────────────

/** Messages folded per batch of the backfill. */
const BACKFILL_BATCH = 500;

/**
 * Write the folded search text of every message that has none (the messages
 * from before `message_search_text`, or a write whose search row failed), in
 * keyset batches by id, yielding to the event loop between them. Idempotent
 * and safe on several instances (a row another one wrote is left alone).
 * Returns how many rows it wrote.
 */
export async function backfillMessageSearchText(
  opts: { batch?: number; pause?: () => Promise<void> } = {},
): Promise<number> {
  const batch = opts.batch ?? BACKFILL_BATCH;
  const pause = opts.pause ?? (() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  const { messages, messageSearchText } = schema;
  let written = 0;
  let after = '';
  while (true) {
    const rows = await dbAll<{ id: string; content: string }>(
      db
        .select({ id: messages.id, content: messages.content })
        .from(messages)
        .leftJoin(messageSearchText, withSearchText())
        .where(and(gt(messages.id, after), isNull(messageSearchText.messageId)))
        .orderBy(asc(messages.id))
        .limit(batch),
    );
    if (rows.length > 0) {
      await dbRun(
        db
          .insert(messageSearchText)
          .values(
            rows.map((row) => ({ messageId: row.id, text: normalizeSearchText(row.content) })),
          )
          .onConflictDoNothing(),
      );
      written += rows.length;
    }
    if (rows.length < batch) break;
    after = rows[rows.length - 1]!.id;
    await pause();
  }
  searchTextComplete = true;
  return written;
}

/**
 * Run {@link backfillMessageSearchText} in the background and log its outcome.
 * Until it finishes, search also scans the messages without folded text.
 */
export function startMessageSearchTextBackfill(): void {
  const started = performance.now();
  void ResultAsync.fromPromise(backfillMessageSearchText(), errorMessage).match(
    (written) => {
      if (written === 0) return;
      log.info('Message search text backfilled', {
        namespace: 'search',
        written,
        durationMs: Math.round(performance.now() - started),
      });
    },
    (error) =>
      log.warn('Message search text backfill failed; search scans those messages', {
        namespace: 'search',
        error,
      }),
  );
}

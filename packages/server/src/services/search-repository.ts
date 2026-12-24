/**
 * Thread content search backed by the server's database.
 * A substring match on each message's folded text, narrowed by a trigram index
 * on SQLite and joined by tsvector matches on PostgreSQL.
 */

import { errorMessage } from '@funny/shared/errors';
import {
  findFirstTextSearchMatch,
  includesSearchText,
  normalizeSearchText,
} from '@funny/shared/lib/text-search';
import { threadListColumns, type ThreadListRow } from '@funny/shared/repositories';
import { eq, and, asc, desc, gt, inArray, isNull, notInArray, or } from 'drizzle-orm';
import { sql, type SQL } from 'drizzle-orm';
import { ResultAsync } from 'neverthrow';

import { db, dbAll, dbDialect, dbRun, schema } from '../db/index.js';
import { log } from '../lib/logger.js';
import { startSpan } from '../lib/telemetry.js';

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
  const matches = and(
    ...scope,
    eq(messages.threadId, threads.id),
    withSearchText(),
    foldedTextContains(query),
  );
  return sql`${messages.id} in (select ${messageSearchText.messageId} from ${threads} cross join ${messages} cross join ${messageSearchText} where ${matches})`;
}

function foldedTextContains(query: string): SQL {
  const pattern = `%${escapeLike(normalizeSearchText(query.trim()))}%`;
  return sql`${schema.messageSearchText.text} like ${pattern} escape '\\'`;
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

// ── SQLite trigram index ─────────────────────────────────────────

/**
 * The FTS5 query for the rows of `message_search_index` (SQLite, migration
 * 202) that hold every trigram of the folded query: a superset of the messages
 * that contain it. Null when the index cannot answer, and search goes through
 * the user's messages instead:
 *
 * - on PostgreSQL, or while some message may have no folded text;
 * - for a query of under three characters, or with a NUL (it ends a SQL string);
 * - for a case-sensitive query with a sigma, which folds by its place in the
 *   word (`σ` or `ς`): a message may hold the query and not its folded form.
 */
function trigramQuery(query: string, caseSensitive: boolean): string | null {
  if (dbDialect !== 'sqlite' || !searchTextComplete) return null;
  const folded = normalizeSearchText(query.trim());
  const chars = Array.from(folded);
  if (chars.length < 3 || folded.includes('\0')) return null;
  if (caseSensitive && /[σς]/.test(folded)) return null;
  const trigrams = new Set(chars.slice(2).map((_, i) => chars.slice(i, i + 3).join('')));
  return Array.from(trigrams, (trigram) => `"${trigram.replaceAll('"', '""')}"`).join(' AND ');
}

interface IndexedMatch {
  id: string;
  threadId: string;
}

/**
 * The messages whose folded text contains the folded query, by
 * `(timestamp, id)`, among those `filters` let through. `cross join` holds
 * SQLite to the order written: from the rows the index finds to their messages
 * to their threads. The index covers every user, so `filters` must hold the
 * {@link threadScope} of the one who searches.
 */
function indexedMatches(
  trigrams: string,
  query: string,
  filters: readonly SQL[],
  order: 'asc' | 'desc',
): IndexedMatch[] {
  const { messages, threads, messageSearchText } = schema;
  const direction = order === 'desc' ? desc : asc;
  const where = and(
    sql`message_search_index match ${trigrams}`,
    sql`${messageSearchText}.id = message_search_index.rowid`,
    foldedTextContains(query),
    withSearchText(),
    eq(threads.id, messages.threadId),
    ...filters,
  );
  return db.all<IndexedMatch>(sql`
    select ${messages.id} as "id", ${messages.threadId} as "threadId"
    from message_search_index
    cross join ${messageSearchText} cross join ${messages} cross join ${threads}
    where ${where}
    order by ${direction(messages.timestamp)}, ${direction(messages.id)}
  `);
}

/** What a search reads of a message to answer with it. */
function readMessages(where: SQL | undefined) {
  const { messages, threads } = schema;
  return db
    .select({
      threadId: messages.threadId,
      threadTitle: threads.title,
      id: messages.id,
      role: messages.role,
      author: messages.author,
      timestamp: messages.timestamp,
      content: messages.content,
    })
    .from(messages)
    .innerJoin(threads, eq(messages.threadId, threads.id))
    .leftJoin(schema.messageSearchText, withSearchText())
    .where(where);
}

/**
 * The content of these matches, in their order, read in pages so a caller that
 * stops early reads no more. `wanted` is asked right before each page. They are
 * read by id alone: {@link indexedMatches} already kept to the user's threads,
 * and asking for the user again makes SQLite go through all of them.
 */
async function* readMatches(
  matches: readonly IndexedMatch[],
  wanted: (match: IndexedMatch) => boolean = () => true,
) {
  for (let i = 0; i < matches.length; i += SCAN_PAGE_SIZE) {
    const ids = matches
      .slice(i, i + SCAN_PAGE_SIZE)
      .flatMap((match) => (wanted(match) ? [match.id] : []));
    if (ids.length === 0) continue;
    const rows = await dbAll(readMessages(inArray(schema.messages.id, ids)));
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const id of ids) {
      const row = byId.get(id);
      if (row) yield row;
    }
  }
}

// ── Keyset scan ──────────────────────────────────────────────────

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

/**
 * Run a search in a span: how long it took, how many results it gave and
 * which way it went, never the text searched for.
 */
async function traced<T>(
  name: string,
  opts: { query?: string; caseSensitive?: boolean },
  search: () => Promise<T>,
  count: (results: T) => number,
): Promise<T> {
  const span = startSpan(name, {
    attributes: {
      'search.trigram_index': trigramQuery(opts.query ?? '', opts.caseSensitive ?? false) !== null,
      'search.text_complete': searchTextComplete,
    },
  });
  try {
    const results = await search();
    span.attributes['search.results'] = count(results);
    span.end('ok');
    return results;
  } catch (error) {
    // Not the error's message: a failed query's names its parameters.
    span.end('error', 'search failed');
    throw error;
  }
}

interface ThreadContentSearch {
  query: string;
  projectId?: string;
  userId: string;
  caseSensitive?: boolean;
}

/** The user's threads with a message that contains the text, each with a snippet of one. */
export function searchThreadIdsByContent(opts: ThreadContentSearch): Promise<Map<string, string>> {
  return traced(
    'search.thread_ids',
    opts,
    () => threadIdsByContent(opts),
    (threads) => threads.size,
  );
}

async function threadIdsByContent(opts: ThreadContentSearch): Promise<Map<string, string>> {
  const { query, projectId, userId, caseSensitive = false } = opts;
  if (!query.trim()) return new Map();

  // tsvector is inherently case-insensitive (tokens are lowercased). SQLite and
  // case-sensitive search always use the LIKE path, an exact substring match.
  if (dbDialect !== 'pg' || caseSensitive || needsLikeFallback(query)) {
    return await searchViaLike(query, projectId, userId, caseSensitive);
  }

  // Use the index for a fast first pass, then merge a normalized substring
  // search. FTS tokenizers do not fold all diacritics consistently, so the
  // normalized pass is needed for results such as `nina` → `niña`.
  try {
    const indexedResults = await searchViaTsvector(query, projectId, userId);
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

interface ThreadMessageSearch {
  userId: string;
  query?: string;
  author?: string;
  since?: string;
  until?: string;
  projectId?: string;
  limit?: number;
  caseSensitive?: boolean;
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
 * time filters compose in a single dialect-agnostic query (tsvector can't be
 * combined with the structured filters cleanly).
 *
 * At least one positive filter (query/author/since/until) is required; with
 * only the user scope it returns [] rather than the user's entire history.
 */
export function searchThreadMessages(opts: ThreadMessageSearch): Promise<ThreadMessageMatch[]> {
  return traced(
    'search.thread_messages',
    opts,
    () => threadMessages(opts),
    (matches) => matches.length,
  );
}

/** The structured filters of a message search. */
function messageFilters(author: string, since?: string, until?: string): SQL[] {
  const { messages } = schema;
  const filters: SQL[] = [];
  if (author) {
    filters.push(sql`${messages.author} like ${`%${escapeLike(author)}%`} escape '\\'`);
  }
  if (since) filters.push(sql`${messages.timestamp} >= ${since}`);
  if (until) filters.push(sql`${messages.timestamp} <= ${until}`);
  return filters;
}

async function threadMessages(opts: ThreadMessageSearch): Promise<ThreadMessageMatch[]> {
  const { userId, projectId, since, until, limit = 50, caseSensitive = false } = opts;
  const query = opts.query?.trim() ?? '';
  const author = opts.author?.trim() ?? '';

  if (!userId) return [];
  if (!query && !author && !since && !until) return [];

  const scope = threadScope(userId, projectId);
  const filters = [...scope, ...messageFilters(author, since, until)];

  const cap = Math.max(1, Math.min(500, Math.trunc(limit) || 50));

  const results: ThreadMessageMatch[] = [];
  for await (const row of newestCandidates(query, caseSensitive, scope, filters)) {
    if (query && !includesSearchText(row.content, query, caseSensitive)) continue;
    results.push({
      threadId: row.threadId,
      threadTitle: row.threadTitle,
      messageId: row.id,
      role: row.role,
      author: row.author,
      timestamp: row.timestamp,
      snippet: query ? snippetAround(row.content, query, caseSensitive) : opening(row.content),
    });
    if (results.length >= cap) break;
  }
  return results;
}

/**
 * The messages `filters` let through that may contain the query (all of them
 * without one), newest first: a superset of the matches, since only JS makes
 * the exact Unicode-aware comparison. Read in pages, so the caller can stop.
 */
function newestCandidates(
  query: string,
  caseSensitive: boolean,
  scope: readonly SQL[],
  filters: readonly SQL[],
) {
  const trigrams = trigramQuery(query, caseSensitive);
  if (trigrams) return readMatches(indexedMatches(trigrams, query, filters, 'desc'));
  const contains = query ? contentFilter(query, caseSensitive, scope) : undefined;
  return scanMessages(
    (after) =>
      dbAll(
        readMessages(and(...filters, contains, after))
          .orderBy(desc(schema.messages.timestamp), desc(schema.messages.id))
          .limit(SCAN_PAGE_SIZE),
      ),
    'desc',
  );
}

/** The start of a message, on one line. */
function opening(content: string): string {
  const start = content.slice(0, 80).replace(/\n/g, ' ');
  return content.length > 80 ? `${start}…` : start;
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

  const trigrams = trigramQuery(trimmed, caseSensitive);
  if (trigrams) {
    const matches = indexedMatches(trigrams, trimmed, scope, 'asc');
    return firstMatchPerThread(matches, trimmed, caseSensitive);
  }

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
        readMessages(and(...filters, after))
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
 * Each thread's snippet, from the first of its `matches` (oldest first).
 * Case-insensitive, they are exact and one content per thread is read; else a
 * thread's contents are read until one holds the query as written.
 */
async function firstMatchPerThread(
  matches: IndexedMatch[],
  query: string,
  caseSensitive: boolean,
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const seen = new Set<string>();
  const candidates = caseSensitive
    ? matches
    : matches.filter(({ threadId }) => !seen.has(threadId) && seen.add(threadId));
  const rows = readMatches(candidates, ({ threadId }) => !result.has(threadId));
  for await (const row of rows) {
    if (result.has(row.threadId)) continue;
    if (caseSensitive && !row.content.includes(query)) continue;
    result.set(row.threadId, snippetAround(row.content, query, caseSensitive));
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
  const match = findFirstTextSearchMatch(content, query, caseSensitive);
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

import type { Database } from 'bun:sqlite';
/**
 * search-repository: the case-insensitive search must narrow rows in SQL
 * (issue #191) instead of loading every message of the user, while keeping
 * accent-insensitive matching (`nina` → `niña`).
 */
import { describe, test, expect, beforeAll, beforeEach, spyOn } from 'bun:test';

import { SEARCH_QUERY_MAX_LENGTH, threadQueries } from '@funny/shared/contracts/threads';
import { normalizeSearchText } from '@funny/shared/lib/text-search';
import { dataOperationNamed } from '@funny/shared/runner-data-operations';
import { eq } from 'drizzle-orm';

import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { seedMessage, seedProject, seedThread } from '../helpers/test-db.js';

let t: TestApp;
let repo: typeof import('../../services/search-repository.js');

beforeAll(async () => {
  t = await createTestApp();
  repo = await import('../../services/search-repository.js');
});

function seed(contents: Record<string, string>) {
  seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
  let n = 0;
  for (const [threadId, content] of Object.entries(contents)) {
    seedThread(t.db, { id: threadId, projectId: 'p1', userId: 'user-1' });
    seedMessage(t.db, {
      id: `m-${threadId}`,
      threadId,
      content,
      timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, n++)).toISOString(),
    });
  }
}

/** Message ids the SQL prefilter lets through (what gets loaded into JS). */
function prefiltered(query: string): string[] {
  const { schema, db } = t;
  return db
    .select({ id: schema.messages.id })
    .from(schema.messages)
    .where(repo.contentPrefilter(query))
    .all()
    .map((r) => r.id)
    .sort();
}

beforeEach(() => {
  t.cleanup();
  repo.forgetSearchTextBackfill();
});

describe('contentPrefilter (case-insensitive)', () => {
  test('excludes all-ASCII messages that cannot match an ASCII query', () => {
    seed({
      hit: 'The LOGIN form is broken',
      miss: 'nothing related here',
    });
    expect(prefiltered('login')).toEqual(['m-hit']);
  });

  test('leaves a message with any non-ASCII character to the JS check', () => {
    seed({ arrows: 'unicode → but no match…', miss: 'nothing related here' });
    expect(prefiltered('login')).toEqual(['m-arrows']);
  });

  test('stays fast on large messages', () => {
    // Regression: a bracket class with hundreds of ranges made SQLite's GLOB
    // take ~0.5 s per MB of content (4 s here), blocking the event loop.
    const big = 'lorem ipsum dolor sit amet '.repeat(40_000); // ~1 MB, ASCII
    seed(Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`big${i}`, big])));
    const started = performance.now();
    expect(prefiltered('login')).toEqual([]);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  test('keeps messages whose accents or combining marks fold onto the query', () => {
    seed({
      nfc: 'La niña tomó café',
      nfd: 'La niña',
      keycap: 'press 1️⃣ now',
      miss: 'plain text',
    });
    expect(prefiltered('nina')).toEqual(['m-keycap', 'm-nfc', 'm-nfd']);
  });

  test('keeps a message for every character that folds onto ASCII or is erased', () => {
    // Exhaustive: any such character inside an ASCII word must not hide the
    // word from SQL, since the JS check (normalizeSearchText) ignores it.
    seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
    seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
    const ids: string[] = [];
    const rows: (typeof t.schema.messages.$inferInsert)[] = [];
    for (let cp = 0x80; cp <= 0x10ffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const ch = String.fromCodePoint(cp);
      const folded = normalizeSearchText(ch);
      if (folded !== '' && !Array.from(folded).some((c) => c.charCodeAt(0) < 0x80)) continue;
      const content = `q${ch}z`;
      if (!normalizeSearchText(content).includes('qz')) continue;
      const id = `cp-${cp.toString(16)}`;
      ids.push(id);
      rows.push({ id, threadId: 't1', role: 'user', content, timestamp: '2026-01-01T00:00:00Z' });
    }
    for (let i = 0; i < rows.length; i += 500) {
      t.db
        .insert(t.schema.messages)
        .values(rows.slice(i, i + 500))
        .run();
    }
    expect(ids.length).toBeGreaterThan(2000);
    expect(prefiltered('qz')).toEqual(ids.sort());
  });

  test('keeps `≠` for a query with `=`', () => {
    seed({ ne: 'if a≠b then', miss: 'if a<b then' });
    expect(prefiltered('a=b')).toEqual(['m-ne']);
  });

  test('a non-ASCII query only loads messages with non-ASCII text', () => {
    seed({ ru: 'Привет мир', ascii: 'hello world' });
    expect(prefiltered('привет')).toEqual(['m-ru']);
  });

  test('escapes LIKE wildcards in the query', () => {
    seed({ literal: 'set 100% now', other: 'set 1000 now' });
    expect(prefiltered('100%')).toEqual(['m-literal']);
  });
});

describe('search results', () => {
  test('searchThreadIdsByContent still matches accent-insensitively', async () => {
    seed({ t1: 'La niña tomó café', t2: 'nothing' });
    const res = await repo.searchThreadIdsByContent({ query: 'cafe', userId: 'user-1' });
    expect([...res.keys()]).toEqual(['t1']);
  });

  test('searchThreadMessages pages past the first batch without repeats', async () => {
    seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
    seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
    const rows = Array.from({ length: 1200 }, (_, i) => ({
      id: `m${String(i).padStart(4, '0')}`,
      threadId: 't1',
      role: 'user',
      // Every message passes the SQL prefilter (accented), only every 3rd matches.
      content: i % 3 === 0 ? 'café hit' : 'café',
      // Shared timestamps force the id tie-break across page boundaries.
      timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, Math.floor(i / 7))).toISOString(),
    }));
    for (let i = 0; i < rows.length; i += 500) {
      t.db
        .insert(t.schema.messages)
        .values(rows.slice(i, i + 500))
        .run();
    }
    const res = await repo.searchThreadMessages({
      userId: 'user-1',
      query: 'cafe hit',
      limit: 500,
    });
    const expected = rows
      .filter((_, i) => i % 3 === 0)
      .map((r) => r.id)
      .reverse();
    expect(res.map((r) => r.messageId)).toEqual(expected);
  });

  test('searchThreadMessages honours the limit, most recent first', async () => {
    seed({ a: 'match one', b: 'no', c: 'Match two', d: 'MATCH three' });
    const res = await repo.searchThreadMessages({ userId: 'user-1', query: 'match', limit: 2 });
    expect(res.map((r) => r.messageId)).toEqual(['m-d', 'm-c']);
  });
});

describe('message_search_text', () => {
  function searchTextOf(messageId: string): string | undefined {
    const { schema, db } = t;
    return db
      .select({ text: schema.messageSearchText.text })
      .from(schema.messageSearchText)
      .where(eq(schema.messageSearchText.messageId, messageId))
      .get()?.text;
  }

  test('a search matches the folded text, without scanning the content', async () => {
    // The folded row decides: the content (accented, so the old pre-filter
    // would load it) is never read for a message that has one.
    seed({ t1: 'Probé Terraform', t2: 'otra café' });
    await repo.backfillMessageSearchText();
    t.db
      .update(t.schema.messageSearchText)
      .set({ text: 'unrelated' })
      .where(eq(t.schema.messageSearchText.messageId, 'm-t1'))
      .run();
    const res = await repo.searchThreadMessages({ userId: 'user-1', query: 'terraform' });
    expect(res).toEqual([]);
  });

  test('a message without a folded row is still found through its content', async () => {
    seed({ t1: 'Probé Terraform', t2: 'nada' });
    const res = await repo.searchThreadIdsByContent({ query: 'terraform', userId: 'user-1' });
    expect([...res.keys()]).toEqual(['t1']);
  });

  test('after the backfill, searches still fold case and accents', async () => {
    seed({ t1: 'La NIÑA tomó café', t2: 'Probé Pulumi', t3: 'nothing' });
    expect(await repo.backfillMessageSearchText()).toBe(3);
    expect(searchTextOf('m-t1')).toBe(normalizeSearchText('La NIÑA tomó café'));

    const nina = await repo.searchThreadIdsByContent({ query: 'nina', userId: 'user-1' });
    expect([...nina.keys()]).toEqual(['t1']);
    const pulumi = await repo.searchThreadMessages({ userId: 'user-1', query: 'PULUMI' });
    expect(pulumi.map((r) => r.messageId)).toEqual(['m-t2']);
  });

  test('the backfill writes only missing rows, in batches, and is idempotent', async () => {
    seed(Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`t${i}`, `mensaje ${i}`])));
    let pauses = 0;
    const pause = async () => {
      pauses++;
    };
    expect(await repo.backfillMessageSearchText({ batch: 3, pause })).toBe(7);
    expect(pauses).toBe(2);
    expect(await repo.backfillMessageSearchText({ batch: 3, pause })).toBe(0);
  });

  test('the message repository writes the folded row on insert and edit', async () => {
    const { createMessageRepository } = await import('@funny/shared/repositories');
    const { dbAll, dbGet, dbRun } = await import('../../db/index.js');
    const messages = createMessageRepository({ db: t.db, schema: t.schema, dbAll, dbGet, dbRun });
    seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
    seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });

    const id = await messages.insertMessage({ threadId: 't1', role: 'user', content: 'Árbol' });
    expect(searchTextOf(id)).toBe('arbol');
    await messages.updateMessage(id, 'Otoño');
    expect(searchTextOf(id)).toBe('otono');
  });

  test('after the backfill, a message written later is found without the content scan', async () => {
    const { createMessageRepository } = await import('@funny/shared/repositories');
    const { dbAll, dbGet, dbRun } = await import('../../db/index.js');
    const messages = createMessageRepository({ db: t.db, schema: t.schema, dbAll, dbGet, dbRun });
    seed({ old: 'Probé Terraform ayer' });
    await repo.backfillMessageSearchText();
    seedThread(t.db, { id: 'new', projectId: 'p1', userId: 'user-1' });
    await messages.insertMessage({ threadId: 'new', role: 'user', content: 'Más TERRAFORM' });
    // Written behind the repository's back: skipped once the backfill has run.
    seedThread(t.db, { id: 'raw', projectId: 'p1', userId: 'user-1' });
    seedMessage(t.db, { id: 'm-raw', threadId: 'raw', content: 'terraform' });

    const res = await repo.searchThreadIdsByContent({ query: 'terraform', userId: 'user-1' });
    expect([...res.keys()].sort()).toEqual(['new', 'old']);
    expect(res.get('new')).toBe('Más TERRAFORM');
  });
});

describe('the cost of one search', () => {
  test('without the index, the folded text of other users is never compared', async () => {
    seed({ t1: 'Probé Terraform' });
    await repo.backfillMessageSearchText();
    // SAFETY: drizzle keeps the bun:sqlite database it runs on as `$client`.
    const client: Database = (t.db as any).$client;
    const prepared = spyOn(client, 'prepare');
    // Under three characters: the trigram index cannot answer.
    await repo.searchThreadMessages({ userId: 'user-1', query: 'te' });
    await repo.searchThreadIdsByContent({ query: 't_', userId: 'user-1' });
    const statements = prepared.mock.calls
      .map(([sql]) => sql)
      .filter((sql) => sql.includes('message_search_text') && sql.includes('like'));
    prepared.mockRestore();

    expect(statements).toHaveLength(2);
    for (const sql of statements) {
      const plan = client
        .query<{ detail: string }, null[]>(`explain query plan ${sql}`)
        .all(...Array.from(sql.matchAll(/\?/g), () => null))
        .map((step) => step.detail);
      expect(plan.join('\n')).toContain('SEARCH message_search_text');
      expect(plan.filter((step) => /^SCAN (message|thread)/.test(step))).toEqual([]);
    }
  });

  test('the index is read by its trigrams, and the rest by key', async () => {
    seed({ t1: 'Probé Terraform' });
    await repo.backfillMessageSearchText();
    // SAFETY: drizzle keeps the bun:sqlite database it runs on as `$client`.
    const client: Database = (t.db as any).$client;
    const prepared = spyOn(client, 'prepare');
    await repo.searchThreadMessages({ userId: 'user-1', query: 'terraform' });
    const statements = prepared.mock.calls.map(([sql]) => sql);
    prepared.mockRestore();

    expect(statements).toHaveLength(2);
    const plans = statements.map((sql) =>
      client
        .query<{ detail: string }, string[]>(`explain query plan ${sql}`)
        .all(...Array.from(sql.matchAll(/\?/g), () => '"ter"'))
        .map((step) => step.detail),
    );
    // `M`: FTS5 answers from a MATCH, not from a scan of its rows.
    expect(plans[0][0]).toMatch(/^SCAN message_search_index VIRTUAL TABLE INDEX \d+:M/);
    for (const step of [...plans[0].slice(1), ...plans[1]]) expect(step).not.toStartWith('SCAN');
  });

  test('a longer text than anyone searches for is refused before the database', () => {
    const q = 'x'.repeat(SEARCH_QUERY_MAX_LENGTH + 1);
    const agentSearch = dataOperationNamed('data:search_threads')?.input;
    for (const text of [q, q.slice(1)]) {
      const accepted = text !== q;
      expect(threadQueries.searchContent.safeParse({ q: text }).success).toBe(accepted);
      expect(threadQueries.searchMessages.safeParse({ q: text }).success).toBe(accepted);
      expect(agentSearch?.safeParse({ query: text }).success).toBe(accepted);
      expect(agentSearch?.safeParse({ author: text }).success).toBe(accepted);
    }
  });
});

describe('searchThreadRows', () => {
  test('returns the rows matching by title or content, title matches first, scoped to the user', async () => {
    seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
    seedProject(t.db, { id: 'p2', userId: 'user-1', path: '/b' });
    seedThread(t.db, { id: 'by-content', projectId: 'p1', title: 'Other work' });
    seedThread(t.db, { id: 'by-title', projectId: 'p1', title: 'Fix the Niña LOGIN' });
    seedThread(t.db, { id: 'elsewhere', projectId: 'p2', title: 'login in p2' });
    seedThread(t.db, { id: 'miss', projectId: 'p1', title: 'Unrelated' });
    seedThread(t.db, { id: 'foreign', projectId: 'p1', userId: 'user-2', title: 'login too' });
    seedMessage(t.db, { id: 'm1', threadId: 'by-content', content: 'the login form' });

    const content = await repo.searchThreadIdsByContent({ query: 'login', userId: 'user-1' });
    const rows = await repo.searchThreadRows({
      query: 'login',
      userId: 'user-1',
      contentMatchIds: [...content.keys()],
    });
    expect(rows.map((r) => r.id).sort()).toEqual(['by-content', 'by-title', 'elsewhere']);
    expect(rows.at(-1)?.id).toBe('by-content');

    const inP1 = await repo.searchThreadRows({
      query: 'nina',
      projectId: 'p1',
      userId: 'user-1',
      contentMatchIds: [],
    });
    expect(inP1.map((r) => r.id)).toEqual(['by-title']);
  });

  test('answers at most 200 rows, title matches first, without the init info columns', async () => {
    seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
    for (let i = 0; i < 260; i++) {
      seedThread(t.db, {
        id: `t-${String(i).padStart(3, '0')}`,
        projectId: 'p1',
        title: i % 2 === 0 ? `login ${i}` : `other ${i}`,
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
      });
    }
    const odd = Array.from({ length: 130 }, (_, i) => `t-${String(i * 2 + 1).padStart(3, '0')}`);

    const rows = await repo.searchThreadRows({
      query: 'login',
      userId: 'user-1',
      contentMatchIds: odd,
    });

    expect(rows).toHaveLength(200);
    // All 130 title matches, newest first, then the newest content matches.
    expect(rows.slice(0, 130).every((r) => r.title.startsWith('login'))).toBe(true);
    expect(rows[0].id).toBe('t-258');
    expect(rows[130].id).toBe('t-259');
    expect(rows[0]).not.toHaveProperty('initTools');
  });
});

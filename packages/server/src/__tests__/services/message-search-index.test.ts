import type { Database } from 'bun:sqlite';
/**
 * The trigram index of message search (SQLite, migration
 * 202612242110_message_search_index): it answers what the search without it answers,
 * only with the searching user's messages, and follows every write.
 */
import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';

import { createMigrationContext } from '@funny/shared/db/migrate';
import { eq, sql } from 'drizzle-orm';

import { indexMessageSearchText } from '../../db/migrate.js';
import { messages, messageSearchText, threads } from '../../db/schema.js';
import { telemetry } from '../../lib/telemetry.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { createTestDb, seedMessage, seedProject, seedThread } from '../helpers/test-db.js';

let t: TestApp;
let repo: typeof import('../../services/search-repository.js');

beforeAll(async () => {
  t = await createTestApp();
  repo = await import('../../services/search-repository.js');
});

beforeEach(() => {
  t.cleanup();
  repo.forgetSearchTextBackfill();
  seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
  seedProject(t.db, { id: 'p2', userId: 'user-1', path: '/b' });
});

let clock = 0;
function say(threadId: string, id: string, content: string) {
  const timestamp = new Date(Date.UTC(2026, 0, 1, 0, 0, clock++)).toISOString();
  seedMessage(t.db, { id, threadId, content, timestamp });
}

type Search = { query: string; caseSensitive?: boolean; projectId?: string; userId?: string };

/** What both searches answer now. */
async function answers(search: Search) {
  const opts = { userId: 'user-1', ...search };
  return {
    messages: await repo.searchThreadMessages({ ...opts, limit: 500 }),
    threads: [...(await repo.searchThreadIdsByContent(opts))].sort(),
  };
}

const found = async (query: string) =>
  (await answers({ query })).messages.map((m) => m.messageId).sort();

/** FTS5 compares the index with the table's rows and throws when they differ. */
function checkIndex(db: Pick<TestApp['db'], 'run'> = t.db) {
  db.run(sql`
    INSERT INTO message_search_index (message_search_index, rank) VALUES ('integrity-check', 1)
  `);
}

describe('search with the trigram index', () => {
  test('answers the same as the search without it', async () => {
    seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
    seedThread(t.db, { id: 't2', projectId: 'p2', userId: 'user-1' });
    const contents = [
      'La NIÑA tomó café',
      'la nin\u0303a, otra vez',
      'set 100% now',
      'set 1000 now',
      'call apply_patch here',
      'call applyXpatch here',
      'path C:\\temp\\new "quoted" OR NOT text*',
      'CI is green',
      'the ci job',
      'ΟΔΟΣ ΟΔΟΣΑ',
      'İstanbul straße 각각',
      '日本語のテキスト',
      'press 1️⃣ now 👩‍💻',
      'a≠b and a=b',
      `${'long text '.repeat(200)}needle at the end`,
      '',
    ];
    contents.forEach((content, i) => say(i % 2 ? 't2' : 't1', `m${i}`, content));

    const queries = [
      ...['nina', 'NIÑA', 'niña', 'café', '100%', '%', '%%%', '___', 'apply_patch', 'y_p'],
      ...['C:\\temp', '"quoted"', '" OR', 'text*', 'OR NOT', 'ci', 'CI', 'c', 'ñ', 'the'],
      ...['ΟΔΟΣ', 'οδος', 'ΔΟΣΑ', 'istanbul', 'straße', '각각', '가', '日本', '日本語', '1️⃣'],
      ...['👩‍💻 ', '👩', 'a=b', 'a≠b', 'needle at', '  now  ', 'absent text', 'now\0x', '\u0301'],
    ];
    const searches: Search[] = queries.flatMap((query) => [
      { query },
      { query, caseSensitive: true },
      { query, projectId: 'p1' },
    ]);

    // Every message has its folded text, but the process does not know it yet:
    // search does not use the index.
    await repo.backfillMessageSearchText();
    repo.forgetSearchTextBackfill();
    const without = [];
    for (const search of searches) without.push(await answers(search));
    await repo.backfillMessageSearchText();
    for (const [i, search] of searches.entries()) {
      expect({ search, ...(await answers(search)) }).toEqual({ search, ...without[i] });
    }
    expect(without.filter((answer) => answer.messages.length > 0).length).toBeGreaterThan(50);
  });

  test('pages, limit, author and time window work on the matches', async () => {
    seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
    const rows = Array.from({ length: 1200 }, (_, i) => ({
      id: `m${String(i).padStart(4, '0')}`,
      threadId: 't1',
      role: 'user',
      author: i % 2 ? 'ana' : 'luis',
      // The first page of the case-sensitive search holds no match.
      content: i < 100 ? 'Needle' : 'needle',
      timestamp: `2026-01-01T00:00:${String(Math.floor(i / 30)).padStart(2, '0')}.000Z`,
    }));
    for (let i = 0; i < rows.length; i += 400) {
      t.db
        .insert(t.schema.messages)
        .values(rows.slice(i, i + 400))
        .run();
    }
    await repo.backfillMessageSearchText();
    const ids = async (opts: Partial<Parameters<typeof repo.searchThreadMessages>[0]>) =>
      (await repo.searchThreadMessages({ userId: 'user-1', query: 'needle', ...opts })).map(
        (match) => match.messageId,
      );
    const newest = rows.map((row) => row.id).reverse();

    expect(await ids({ limit: 500 })).toEqual(newest.slice(0, 500));
    expect(await ids({ limit: 3 })).toEqual(newest.slice(0, 3));
    expect(await ids({ query: 'Needle', caseSensitive: true, limit: 500 })).toEqual(
      newest.slice(1100),
    );
    expect(await ids({ author: 'ana', until: '2026-01-01T00:00:00.000Z' })).toEqual(
      newest.slice(1170).filter((id) => Number(id.slice(1)) % 2 === 1),
    );
  });

  test('never answers with a message of another user', async () => {
    seedThread(t.db, { id: 'mine', projectId: 'p1', userId: 'user-1' });
    // In the same project, and with the same text.
    seedThread(t.db, { id: 'theirs', projectId: 'p1', userId: 'user-2' });
    say('mine', 'm-mine', 'the shared secret');
    say('theirs', 'm-theirs', 'the shared secret');
    await repo.backfillMessageSearchText();

    for (const query of ['shared secret', 'th', 'secret']) {
      for (const caseSensitive of [false, true]) {
        for (const projectId of [undefined, 'p1']) {
          const mine = await answers({ query, caseSensitive, projectId });
          expect(mine.messages.map((m) => m.messageId)).toEqual(['m-mine']);
          expect(mine.threads.map(([id]) => id)).toEqual(['mine']);
          const theirs = await answers({ query, caseSensitive, projectId, userId: 'user-2' });
          expect(theirs.messages.map((m) => m.messageId)).toEqual(['m-theirs']);
          expect(theirs.threads.map(([id]) => id)).toEqual(['theirs']);
        }
      }
    }
    const nobody = await answers({ query: 'secret', userId: 'user-3' });
    expect(nobody).toEqual({ messages: [], threads: [] });
  });

  test('its span says how the search went, never what was searched', async () => {
    seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
    say('t1', 'm1', 'the confidential plan');
    await repo.backfillMessageSearchText();
    const spans: Parameters<typeof telemetry.addSpan>[0][] = [];
    const addSpan = telemetry.addSpan;
    telemetry.addSpan = (span) => void spans.push(span);
    try {
      await answers({ query: 'confidential' });
    } finally {
      telemetry.addSpan = addSpan;
    }
    expect(spans.map((span) => span.name)).toEqual(['search.thread_messages', 'search.thread_ids']);
    for (const span of spans) {
      expect(span.attributes).toMatchObject({ 'search.results': 1, 'search.trigram_index': true });
    }
    expect(JSON.stringify(spans)).not.toContain('confidential');
  });
});

describe('the index follows message_search_text', () => {
  test('on insert, edit, delete and a cascaded delete', async () => {
    const { createMessageRepository } = await import('@funny/shared/repositories');
    const { dbAll, dbGet, dbRun } = await import('../../db/index.js');
    const { db, schema } = t;
    const repository = createMessageRepository({ db, schema, dbAll, dbGet, dbRun });
    seedThread(db, { id: 't1', projectId: 'p1', userId: 'user-1' });
    seedThread(db, { id: 't2', projectId: 'p1', userId: 'user-1' });
    await repo.backfillMessageSearchText();

    const a = await repository.insertMessage({ threadId: 't1', role: 'user', content: 'Árbol' });
    const b = await repository.insertMessage({ threadId: 't1', role: 'user', content: 'arbolito' });
    const c = await repository.insertMessage({ threadId: 't2', role: 'user', content: 'el árbol' });
    expect(await found('arbol')).toEqual([a, b, c].sort());
    checkIndex();

    await repository.updateMessage(a, 'Otoño');
    expect(await found('arbol')).toEqual([b, c].sort());
    expect(await found('otono')).toEqual([a]);
    checkIndex();

    db.delete(messages).where(eq(messages.id, b)).run();
    checkIndex();
    db.delete(threads).where(eq(threads.id, 't2')).run();
    checkIndex();
    expect(await found('arbol')).toEqual([]);
    const indexed = db.all(
      sql`SELECT rowid FROM message_search_index WHERE message_search_index MATCH '"arb"'`,
    );
    expect(indexed).toEqual([]);
  });

  test('through a VACUUM after deletes', async () => {
    seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
    for (let i = 0; i < 20; i++) say('t1', `m${i}`, `mensaje número ${i}`);
    await repo.backfillMessageSearchText();
    for (let i = 0; i < 20; i += 2)
      t.db
        .delete(messages)
        .where(eq(messages.id, `m${i}`))
        .run();
    t.db.run(sql`VACUUM`);
    checkIndex();
    expect(await found('numero 13')).toEqual(['m13']);
    expect(await found('numero 12')).toEqual([]);
  });

  test('the migration indexes the messages that were there', async () => {
    const { db } = createTestDb();
    // The database as the server left it before the migration.
    db.run(sql`DROP TABLE message_search_index`);
    db.run(sql`DROP TABLE message_search_text`);
    db.run(sql`
      CREATE TABLE message_search_text (
        message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
        text TEXT NOT NULL
      )
    `);
    seedProject(db, { id: 'p1', userId: 'user-1', path: '/a' });
    seedThread(db, { id: 't1', projectId: 'p1', userId: 'user-1' });
    const rows = ['arbol', 'otono', 'arbolito'].map((text, i) => ({ messageId: `m${i}`, text }));
    for (const { messageId, text } of rows) {
      seedMessage(db, { id: messageId, threadId: 't1', content: text });
    }
    db.insert(messageSearchText).values(rows).run();

    await indexMessageSearchText(createMigrationContext(db));

    checkIndex(db);
    expect(db.select().from(messageSearchText).all()).toEqual(rows);
    const matching = () =>
      db
        .all<{ id: string }>(
          sql`
            SELECT message_id AS id FROM message_search_text WHERE id IN
              (SELECT rowid FROM message_search_index WHERE message_search_index MATCH '"arb"')
            ORDER BY message_id
          `,
        )
        .map((row) => row.id);
    expect(matching()).toEqual(['m0', 'm2']);

    // The triggers and the foreign key are on the table made again.
    // SAFETY: drizzle keeps the bun:sqlite database it runs on as `$client`.
    const client: Database = (db as any).$client;
    client.exec('PRAGMA foreign_keys = ON');
    db.delete(messages).where(eq(messages.id, 'm0')).run();
    checkIndex(db);
    expect(matching()).toEqual(['m2']);
  });
});

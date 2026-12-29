/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * The last answer about each branch's pull request, kept across restarts of
 * the runner in `<data dir>/pr-info.db` (only its owner can read it; no token
 * is stored). `pr-info-cache.ts` is its only user, and decides what an answer
 * from here is good for: it was not confirmed by this process, so it is a last
 * known answer, never a fresh one.
 *
 * Every answer is also held in memory, so a read never touches the disk. The
 * file is an optimization: when it cannot be read or written, a warning is
 * logged once and the store goes on in memory.
 */

import type { Database } from 'bun:sqlite';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';

import type { BranchPRInfo } from '@funny/core/git';
import { namedTransaction } from '@funny/shared/db/measured-sqlite';
import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { z } from 'zod';

import { DATA_DIR } from '../lib/data-dir.js';
import { log } from '../lib/logger.js';
import { openPrivateDatabase } from './private-database.js';

/** Beyond this many branches, the ones answered longest ago are forgotten. */
const MAX_ANSWERS = 10_000;

export interface StoredPRAnswer {
  /** `null`: the branch had no pull request. */
  data: BranchPRInfo | null;
  /** When GitHub answered. */
  ts: number;
}

const answerSchema = z
  .object({
    prNumber: z.number().int().positive(),
    // Shown as a link.
    prUrl: z.string().regex(/^https?:\/\//),
    prState: z.enum(['OPEN', 'MERGED', 'CLOSED']),
    headSha: z.string().optional(),
    baseBranch: z.string().optional(),
  })
  .nullable();

const rowSchema = z.object({ key: z.string(), answer: z.string(), answered_at: z.number() });

export class PRInfoStore {
  /** Oldest answer first. */
  private readonly answers = new Map<string, StoredPRAnswer>();

  /** Without a database the answers last as long as the process. */
  constructor(
    private database: Database | null = null,
    private readonly maxAnswers = MAX_ANSWERS,
  ) {
    if (database) this.load(database);
  }

  get(key: string): StoredPRAnswer | undefined {
    return this.answers.get(key);
  }

  keys(): Iterable<string> {
    return this.answers.keys();
  }

  /** Keep these answers, given now, in one write. */
  put(answers: Iterable<readonly [key: string, data: BranchPRInfo | null]>): void {
    const ts = Date.now();
    const kept = [...answers];
    for (const [key, data] of kept) {
      this.answers.delete(key);
      this.answers.set(key, { data, ts });
    }
    const forgotten = this.dropOldest();
    this.write((database) => {
      const insert = database.query(
        'INSERT OR REPLACE INTO pr_answers (key, answer, answered_at) VALUES (?, ?, ?)',
      );
      for (const [key, data] of kept) insert.run(key, JSON.stringify(data), ts);
      deleteRows(database, forgotten);
    });
  }

  remove(keys: readonly string[]): void {
    const known = keys.filter((key) => this.answers.delete(key));
    if (known.length > 0) this.write((database) => deleteRows(database, known));
  }

  close(): void {
    this.database?.close();
    this.database = null;
  }

  private load(database: Database): void {
    database.exec(`
      CREATE TABLE IF NOT EXISTS pr_answers (
        key TEXT PRIMARY KEY,
        answer TEXT NOT NULL,
        answered_at INTEGER NOT NULL
      )
    `);
    const now = Date.now();
    const unusable: string[] = [];
    // `rowid` breaks a tie: the answers of one write have the same time.
    const rows = database
      .query('SELECT key, answer, answered_at FROM pr_answers ORDER BY answered_at, rowid')
      .all();
    for (const row of rows) {
      const stored = rowSchema.safeParse(row);
      if (!stored.success) continue;
      const { key, answer, answered_at } = stored.data;
      const data = parseStoredJson(answerSchema, answer, 'pull request answer');
      // A clock that was ahead must not make an answer look new for longer.
      if (data.ok) this.answers.set(key, { data: data.value, ts: Math.min(answered_at, now) });
      else unusable.push(key);
    }
    deleteRows(database, [...unusable, ...this.dropOldest()]);
  }

  /** Forget the answers over the limit; returns their keys. */
  private dropOldest(): string[] {
    const dropped: string[] = [];
    for (const key of this.answers.keys()) {
      if (this.answers.size <= this.maxAnswers) break;
      this.answers.delete(key);
      dropped.push(key);
    }
    return dropped;
  }

  private write(work: (database: Database) => void): void {
    const { database } = this;
    if (!database) return;
    try {
      database.transaction(namedTransaction('pr-info.write', () => work(database)))();
    } catch (error) {
      log.warn('Pull request answers are no longer kept on disk', {
        namespace: 'pr-info-store',
        error: errorMessage(error),
      });
      this.close();
    }
  }
}

function deleteRows(database: Database, keys: readonly string[]): void {
  const remove = database.query('DELETE FROM pr_answers WHERE key = ?');
  for (const key of keys) remove.run(key);
}

function openStore(path: string, maxAnswers: number | undefined): PRInfoStore {
  const database = openPrivateDatabase(path);
  try {
    // Losing the last answers in a power cut costs a lookup each, and waiting
    // for the disk at every answer would block the event loop.
    database.exec('PRAGMA synchronous = NORMAL');
    return new PRInfoStore(database, maxAnswers);
  } catch (error) {
    database.close();
    throw error;
  }
}

/**
 * The store of this file. Never fails: an unreadable file leaves a store in
 * memory, and one that is not a database any more is replaced by an empty one.
 */
export function openPRInfoStore(
  path = resolve(DATA_DIR, 'pr-info.db'),
  maxAnswers?: number,
): PRInfoStore {
  try {
    return openStore(path, maxAnswers);
  } catch (error) {
    log.warn('Could not read the kept pull request answers; starting without them', {
      namespace: 'pr-info-store',
      error: errorMessage(error),
    });
    // Another failure (a lock, a full disk) says nothing about the file's content.
    const code = error instanceof Error && 'code' in error ? String(error.code) : '';
    const corrupt = code.startsWith('SQLITE_CORRUPT') || code === 'SQLITE_NOTADB';
    if (!corrupt) return new PRInfoStore(null, maxAnswers);
  }
  try {
    for (const suffix of ['', '-wal', '-shm']) rmSync(`${path}${suffix}`, { force: true });
    return openStore(path, maxAnswers);
  } catch (error) {
    log.warn('Could not replace the file of the pull request answers', {
      namespace: 'pr-info-store',
      error: errorMessage(error),
    });
    return new PRInfoStore(null, maxAnswers);
  }
}

// In memory until the runner starts (`initRuntime`): a test or a script that
// only imports this module never opens the user's file.
let current = new PRInfoStore();

export function prInfoStore(): PRInfoStore {
  return current;
}

/** The store the cache keeps its answers in from now on. */
export function setPRInfoStore(store: PRInfoStore): void {
  current = store;
}

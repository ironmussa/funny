/**
 * GitHub's conditional requests: a GET sends the ETag of the answer it got
 * last time (`If-None-Match`), and GitHub answers 304 when nothing changed. A
 * 304 does not count against the installation's 5,000 calls an hour, so a
 * caller that reads the same things every minute (the issue factory) pays only
 * for what changed, and still sees every change at once.
 *
 * Entries are keyed by a hash of the token and the path: an answer read with
 * one token is never given to a request made with another (GitHub's ETags vary
 * by authorization, and a repository-scoped token only sees its repository).
 */

import { createHash } from 'node:crypto';

/** A GET answer GitHub may confirm unchanged with a 304. */
export interface CachedAnswer {
  etag: string;
  status: number;
  body: string;
  contentType: string | null;
}

export interface EtagCache {
  get(key: string): CachedAnswer | undefined;
  set(key: string, answer: CachedAnswer): void;
}

/** Answers kept, least recently used dropped first. */
const MAX_ENTRIES = 2_000;
/** A larger body (a job log) is not kept: it would crowd out the small, repeated reads. */
const MAX_BODY = 256 * 1024;

/** An in-memory LRU cache of GET answers by their ETag. */
export function createEtagCache(
  maxEntries: number = MAX_ENTRIES,
  maxBody: number = MAX_BODY,
): EtagCache {
  const entries = new Map<string, CachedAnswer>();
  return {
    get(key) {
      const answer = entries.get(key);
      if (!answer) return undefined;
      // Most recently used goes to the end.
      entries.delete(key);
      entries.set(key, answer);
      return answer;
    },
    set(key, answer) {
      if (answer.body.length > maxBody) {
        entries.delete(key);
        return;
      }
      entries.delete(key);
      entries.set(key, answer);
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
  };
}

/** The process's cache, shared by every `createRepoGithub` (the factory makes one per read). */
export const sharedEtagCache: EtagCache = createEtagCache();

/** The cache key of a GET with `token`: the token itself never leaves this function. */
export function etagKey(token: string, path: string): string {
  return `${createHash('sha256').update(token).digest('hex').slice(0, 32)} ${path}`;
}

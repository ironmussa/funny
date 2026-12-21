/**
 * The GET answers the gateway keeps, in memory, least recently used dropped
 * first.
 *
 * Entries are keyed by a hash of the credential, the `Accept` header and the
 * path: an answer read with one credential is never given to a request made
 * with another (a repository-scoped token only sees its repository, and
 * GitHub's ETags vary by authorization).
 */

import { createHash } from 'node:crypto';

/** A GET answer kept for the next read of the same thing. */
export interface CachedAnswer {
  status: number;
  body: ArrayBuffer;
  contentType: string | null;
  /** Sent back as `If-None-Match`; GitHub answers 304 when nothing changed. */
  etag: string | null;
  /** Pagination links (`Link`), which callers read to find the next page. */
  link: string | null;
  /** Last time GitHub gave or confirmed this answer (ms). */
  confirmedAt: number;
}

export interface ResponseCache {
  get(key: string): CachedAnswer | undefined;
  set(key: string, answer: CachedAnswer): void;
  delete(key: string): void;
  clear(): void;
}

/** Answers kept. */
const MAX_ENTRIES = 2_000;
/** A larger body (a job log) is not kept: it would crowd out the small, repeated reads. */
const MAX_BODY_BYTES = 1024 * 1024;

export function createResponseCache(
  maxEntries: number = MAX_ENTRIES,
  maxBodyBytes: number = MAX_BODY_BYTES,
): ResponseCache {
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
      entries.delete(key);
      if (answer.body.byteLength > maxBodyBytes) return;
      entries.set(key, answer);
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
    delete(key) {
      entries.delete(key);
    },
    clear() {
      entries.clear();
    },
  };
}

/**
 * A credential's name inside the gateway (cache keys, rate-limit gates): the
 * credential itself never leaves this function. Requests without one share
 * `anonymous`.
 */
export function credentialFingerprint(authorization: string | null): string {
  if (!authorization) return 'anonymous';
  return createHash('sha256').update(authorization).digest('hex').slice(0, 32);
}

/** The cache key of a GET. */
export function responseKey(fingerprint: string, accept: string, path: string): string {
  return `${fingerprint} ${accept} ${path}`;
}

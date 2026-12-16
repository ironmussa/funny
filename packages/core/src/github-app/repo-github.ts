/**
 * GitHub's REST and GraphQL APIs called with a repository-scoped token: every
 * call asks `tokenFor(repo)` first, and every failure is an error that names
 * the call. The caller decides where the token comes from — the issue factory's
 * own App, or the server's App token capped by a user's access.
 */

import { parseStoredJson } from '@funny/shared/json-validation';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { etagKey, sharedEtagCache, type EtagCache } from './etag-cache.js';
import { createGithubRest } from './installation-tokens.js';

export interface GithubCallError {
  message: string;
  /** GitHub's HTTP status, when it answered. */
  status?: number;
  /** The token source's error kind (e.g. `not-installed`), when the token was refused. */
  kind?: string;
  /** What GitHub said in the body of a refusal (its `message`, or the start of the body). */
  detail?: string;
  /** When GitHub refused for its API rate limit: when the limit resets (ISO time), if it said. */
  rateLimitResetAt?: string;
}

/** A value `JSON.stringify` writes as-is (an `undefined` field is left out). */
type JsonValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/** A REST request body: a JSON object, sent as `JSON.stringify(body)`. */
export type GithubRequestBody = { readonly [key: string]: JsonValue };

/** Where a repository's token comes from. */
export type RepoTokenSource = (
  repo: string,
) => ResultAsync<string, { message: string; kind?: string }>;

export interface RepoGithub {
  /** A JSON answer (`undefined` for 204). */
  json<T>(
    repo: string,
    method: string,
    path: string,
    body?: GithubRequestBody,
  ): ResultAsync<T, GithubCallError>;
  /** A text answer (a job log). */
  text(repo: string, path: string): ResultAsync<string, GithubCallError>;
}

const fail = (message: string, status?: number, kind?: string): GithubCallError => ({
  message,
  status,
  kind,
});

/** At most this much of a refusal's body is kept. */
const MAX_DETAIL = 500;

const REFUSAL_BODY = z.object({ message: z.string() });

/**
 * A refusal for GitHub's API rate limit (403 or 429): the primary limit says
 * so with `x-ratelimit-remaining: 0`, a secondary limit in its body. Answers
 * when it resets (the reset header, else `retry-after`), or `null` when the
 * refusal is not a rate limit.
 */
export function rateLimitRefusal(
  status: number,
  headers: Headers,
  detail: string | undefined,
  now: () => number = Date.now,
): { resetAt: string | undefined } | null {
  if (status !== 403 && status !== 429) return null;
  const exhausted = headers.get('x-ratelimit-remaining') === '0';
  if (!exhausted && !/rate limit/i.test(detail ?? '')) return null;
  const reset = Number(headers.get('x-ratelimit-reset'));
  if (exhausted && Number.isFinite(reset) && reset > 0) {
    return { resetAt: new Date(reset * 1000).toISOString() };
  }
  const retryAfter = Number(headers.get('retry-after'));
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return { resetAt: new Date(now() + retryAfter * 1000).toISOString() };
  }
  return { resetAt: undefined };
}

/** The message of a rate-limit refusal: what ran out and when it comes back. */
function rateLimitMessage(method: string, path: string, resetAt: string | undefined): string {
  const when = resetAt ? `; it resets at ${resetAt.slice(11, 16)} UTC` : '';
  return `GitHub's API rate limit for this repository is used up (${method} ${path} was refused)${when}`;
}

/** What a refusal's body says: its JSON `message` when it has one, else the start of the text. */
function refusalDetail(text: string): string | undefined {
  if (!text) return undefined;
  const parsed = parseStoredJson(REFUSAL_BODY, text, 'GitHub refusal');
  return (parsed.ok ? parsed.value.message : text).slice(0, MAX_DETAIL);
}

export function createRepoGithub(deps: {
  tokenFor: RepoTokenSource;
  fetch?: typeof fetch;
  api?: string;
  userAgent?: string;
  /** GET answers kept by their ETag (`sharedEtagCache` by default; `null`: none). */
  etags?: EtagCache | null;
}): RepoGithub {
  const rest = createGithubRest({ fetch: deps.fetch, api: deps.api, userAgent: deps.userAgent });
  const etags = deps.etags === undefined ? sharedEtagCache : deps.etags;

  /**
   * A GET sends the ETag of its last answer: a 304 (free, GitHub's rate limit
   * does not count it) gives that answer again; a new answer with an ETag is
   * kept for the next time.
   */
  const conditional = (token: string, path: string) =>
    ResultAsync.fromSafePromise(Promise.resolve(etags?.get(etagKey(token, path)))).andThen(
      (cached) =>
        rest(path, { method: 'GET', auth: `token ${token}`, ifNoneMatch: cached?.etag })
          .mapErr((e) => fail(e.message))
          .andThen((res): ResultAsync<Response, GithubCallError> => {
            if (res.status === 304 && cached) {
              return okAsync(
                new Response(cached.body, {
                  status: cached.status,
                  headers: cached.contentType ? { 'content-type': cached.contentType } : {},
                }),
              );
            }
            const etag = res.headers.get('etag');
            if (!etags || !res.ok || res.status === 204 || !etag) return okAsync(res);
            return ResultAsync.fromPromise(res.text(), () =>
              fail(`unreadable answer to GET ${path}`),
            ).map((text) => {
              const contentType = res.headers.get('content-type');
              etags.set(etagKey(token, path), {
                etag,
                status: res.status,
                body: text,
                contentType,
              });
              return new Response(text, { status: res.status, headers: res.headers });
            });
          }),
    );

  const request = (repo: string, method: string, path: string, body?: GithubRequestBody) =>
    deps
      .tokenFor(repo)
      .mapErr((e) => fail(e.message, undefined, e.kind))
      .andThen((token) =>
        method === 'GET'
          ? conditional(token, path)
          : rest(path, {
              method,
              auth: `token ${token}`,
              body: body === undefined ? undefined : JSON.stringify(body),
            }).mapErr((e) => fail(e.message)),
      )
      .andThen((res) => {
        if (res.ok) return okAsync(res);
        return ResultAsync.fromSafePromise(res.text().catch(() => '')).andThen((text) => {
          const detail = refusalDetail(text);
          const limited = rateLimitRefusal(res.status, res.headers, detail);
          const error = fail(
            limited
              ? rateLimitMessage(method, path, limited.resetAt)
              : `GitHub answered ${res.status} to ${method} ${path}`,
            res.status,
          );
          if (detail) error.detail = detail;
          if (limited?.resetAt) error.rateLimitResetAt = limited.resetAt;
          return errAsync(error);
        });
      });

  return {
    json: <T>(repo: string, method: string, path: string, body?: GithubRequestBody) =>
      request(repo, method, path, body).andThen((res): ResultAsync<T, GithubCallError> => {
        if (res.status === 204) {
          // SAFETY: as documented on RepoGithub.json, a 204 answers `undefined`;
          // callers that expect a body name a T for an endpoint that returns one.
          return okAsync(undefined as T);
        }
        // SAFETY: the caller names T after the GitHub REST response of the
        // endpoint it calls; the body is not validated here.
        return ResultAsync.fromPromise(res.json() as Promise<T>, () =>
          fail(`unreadable answer to ${method} ${path}`),
        );
      }),
    text: (repo, path) =>
      request(repo, 'GET', path).andThen((res) =>
        ResultAsync.fromPromise(res.text(), () => fail(`unreadable answer to GET ${path}`)),
      ),
  };
}

/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * Where a failed GitHub call becomes a host error (openspec
 * factory-host-ports, D5): the one place that reads GitHub's HTTP status and
 * the token source's refusal, and names the kind the factory's rules decide
 * from. Every answer of the adapter that leaves through a port goes through
 * `hostResult`.
 */

import type { GithubCallError } from '@funny/core/github-app';
import type { ResultAsync } from 'neverthrow';

import type { HostCallError, HostCallErrorKind } from '../host/index.js';

const RATE_LIMIT = /rate limit/i;

/** Whether GitHub refused for its API rate limit (see `rateLimitRefusal` in `@funny/core/github-app`). */
function rateLimited(error: GithubCallError): boolean {
  if (error.status === 429) return true;
  if (error.status !== 403) return false;
  return (
    error.rateLimitResetAt !== undefined ||
    RATE_LIMIT.test(error.detail ?? '') ||
    RATE_LIMIT.test(error.message)
  );
}

/** The kind of a GitHub failure (pure). */
export function hostErrorKindOf(error: GithubCallError): HostCallErrorKind {
  const { status } = error;
  // A `kind` comes from the token source: GitHub was not called.
  if (status === undefined) return error.kind === undefined ? 'transient' : 'no-access';
  if (rateLimited(error)) return 'rate-limited';
  if (status === 404) return 'not-found';
  if (status === 401 || status === 403) return 'forbidden';
  if (status === 409) return 'conflict';
  if (status >= 500) return 'transient';
  return 'invalid';
}

/** A GitHub failure as the factory's rules see it. The message is GitHub's, unchanged. */
export function toHostCallError(error: GithubCallError): HostCallError {
  const host: HostCallError = { kind: hostErrorKindOf(error), message: error.message };
  if (error.detail !== undefined) host.detail = error.detail;
  if (error.rateLimitResetAt !== undefined) host.resetAt = error.rateLimitResetAt;
  return host;
}

/** A GitHub call's answer as a port hands it out: its failure classified (`toHostCallError`). */
export const hostResult = <T>(
  result: ResultAsync<T, GithubCallError>,
): ResultAsync<T, HostCallError> => result.mapErr(toHostCallError);

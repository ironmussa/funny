import { describe, expect, test } from 'bun:test';

/**
 * The adapter's classification of a GitHub failure (openspec
 * factory-host-ports, D5): the one place that reads GitHub's HTTP status.
 */
import type { GithubCallError } from '@funny/core/github-app';
import { errAsync, okAsync } from 'neverthrow';

import {
  hostErrorKindOf,
  hostResult,
  toHostCallError,
} from '../../../services/factory/github/factory-host-errors.js';
import type { HostCallErrorKind } from '../../../services/factory/host/index.js';

describe('hostErrorKindOf', () => {
  const cases: Array<[string, GithubCallError, HostCallErrorKind]> = [
    ['a 404', { message: 'GitHub answered 404', status: 404 }, 'not-found'],
    ['a 403 that is a refusal', { message: 'GitHub answered 403', status: 403 }, 'forbidden'],
    ['a 401', { message: 'GitHub answered 401', status: 401 }, 'forbidden'],
    ['a 409', { message: 'GitHub answered 409', status: 409 }, 'conflict'],
    ['a 422', { message: 'GitHub answered 422', status: 422 }, 'invalid'],
    ['a 400', { message: 'GitHub answered 400', status: 400 }, 'invalid'],
    ['a 500', { message: 'GitHub answered 500', status: 500 }, 'transient'],
    ['a 502', { message: 'GitHub answered 502', status: 502 }, 'transient'],
    ['no answer at all', { message: 'fetch failed' }, 'transient'],
    ['a 429', { message: 'GitHub answered 429', status: 429 }, 'rate-limited'],
    [
      'a 403 with a reset time',
      { message: 'used up', status: 403, rateLimitResetAt: '2026-01-01T00:00:00.000Z' },
      'rate-limited',
    ],
    [
      'a 403 whose message names the rate limit, without a reset time',
      { message: "GitHub's API rate limit for this repository is used up", status: 403 },
      'rate-limited',
    ],
    [
      'a 403 whose body names a secondary rate limit',
      {
        message: 'GitHub answered 403',
        status: 403,
        detail: 'You have exceeded a secondary rate limit',
      },
      'rate-limited',
    ],
    [
      'an App that is not installed',
      { message: 'not installed', kind: 'not-installed' },
      'no-access',
    ],
    ['an App that is not connected', { message: 'no App', kind: 'not-configured' }, 'no-access'],
    ['an enabler without access', { message: 'no access', kind: 'no-access' }, 'no-access'],
    ['a token GitHub did not mint', { message: 'unreachable', kind: 'github-error' }, 'no-access'],
  ];

  test.each(cases)('%s', (_name, error, kind) => {
    expect(hostErrorKindOf(error)).toBe(kind);
  });
});

describe('toHostCallError', () => {
  test('keeps the message, what GitHub said and the reset time', () => {
    expect(
      toHostCallError({
        message: 'used up',
        status: 403,
        detail: 'API rate limit exceeded',
        rateLimitResetAt: '2026-01-01T00:00:00.000Z',
      }),
    ).toEqual({
      kind: 'rate-limited',
      message: 'used up',
      detail: 'API rate limit exceeded',
      resetAt: '2026-01-01T00:00:00.000Z',
    });
  });

  test('a failure with nothing else to say is its kind and its message', () => {
    expect(toHostCallError({ message: 'GitHub answered 404', status: 404 })).toEqual({
      kind: 'not-found',
      message: 'GitHub answered 404',
    });
  });
});

describe('hostResult', () => {
  const failure: GithubCallError = { message: 'GitHub answered 404', status: 404 };

  test('a failed call answers the host error', async () => {
    const result = await hostResult(errAsync<string, GithubCallError>(failure));
    expect(result._unsafeUnwrapErr()).toEqual({ kind: 'not-found', message: failure.message });
  });

  test('an answer is left as it is', async () => {
    const result = await hostResult(okAsync<string, GithubCallError>('x'));
    expect(result._unsafeUnwrap()).toBe('x');
  });
});

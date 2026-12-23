/**
 * @domain subdomain: Runner Infrastructure
 * @domain subdomain-type: supporting
 * @domain type: infrastructure-service
 * @domain layer: infrastructure
 *
 * GitHub's side of a user authorizing the App (openspec
 * github-app-one-click-connect): the authorization page, and the exchange of a
 * code or a refresh token for the user's tokens. GitHub answers these on
 * github.com, not on its API, with 200 and an `error` field when it refuses.
 */

import { createHash, randomBytes } from 'node:crypto';

import { errorMessage } from '@funny/shared/errors';
import { err, ok, ResultAsync, type Result } from 'neverthrow';
import { z } from 'zod';

import type { ConnectableGithubApp } from './app-config.js';
import type { UserTokens } from './connections.js';

const GITHUB = 'https://github.com';
/** Well inside the renewal lease, so a slow answer is given up before it lapses. */
const TIMEOUT_MS = 10_000;

/**
 * - `refused`: GitHub will never accept this code or refresh token.
 * - `unavailable`: no usable answer (network, 5xx, a wrong client secret).
 *   Nothing is known about the user's authorization.
 */
interface AuthorizationError {
  kind: 'refused' | 'unavailable';
  message: string;
}

/** GitHub's refusals of the code or refresh token itself. */
const REFUSALS = new Set(['bad_verification_code', 'bad_refresh_token']);

const tokensSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive().optional(),
  refresh_token: z.string().min(1).optional(),
  refresh_token_expires_in: z.number().positive().optional(),
});
const answerSchema = z.union([
  tokensSchema,
  z.object({ error: z.string() }),
  z.unknown().transform(() => ({ error: 'an unexpected answer' })),
]);
type Answer = z.infer<typeof answerSchema>;

export function newPkceVerifier(): string {
  return randomBytes(32).toString('base64url');
}

/** Where the user authorizes the App. GitHub returns at once when they already did. */
export function authorizeUrl(
  clientId: string,
  trip: { state: string; verifier: string; redirectUri: string },
): string {
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: trip.redirectUri,
    state: trip.state,
    code_challenge: createHash('sha256').update(trip.verifier).digest('base64url'),
    code_challenge_method: 'S256',
  });
  return `${GITHUB}/login/oauth/authorize?${query.toString()}`;
}

export function createUserAuthorization(deps: { fetch?: typeof fetch; now?: () => number } = {}) {
  const now = deps.now ?? Date.now;
  const later = (seconds: number | undefined) =>
    seconds === undefined ? null : new Date(now() + seconds * 1000).toISOString();

  function readAnswer(answer: Answer): Result<UserTokens, AuthorizationError> {
    if ('error' in answer) {
      return err({
        kind: REFUSALS.has(answer.error) ? 'refused' : 'unavailable',
        message: `GitHub did not grant the user's access: ${answer.error}`,
      });
    }
    return ok({
      accessToken: answer.access_token,
      accessExpiresAt: later(answer.expires_in),
      refreshToken: answer.refresh_token ?? null,
      refreshExpiresAt: later(answer.refresh_token_expires_in),
    });
  }

  function ask(
    app: ConnectableGithubApp,
    grant: Record<string, string>,
  ): ResultAsync<UserTokens, AuthorizationError> {
    const request = async () => {
      const res = await (deps.fetch ?? fetch)(`${GITHUB}/login/oauth/access_token`, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({
          client_id: app.clientId,
          client_secret: app.clientSecret,
          ...grant,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
      return answerSchema.parse(await res.json());
    };
    return ResultAsync.fromPromise(request(), (error): AuthorizationError => ({
      kind: 'unavailable',
      message: errorMessage(error),
    })).andThen(readAnswer);
  }

  return {
    exchange: (
      app: ConnectableGithubApp,
      grant: { code: string; verifier: string; redirectUri: string },
    ) =>
      ask(app, {
        code: grant.code,
        redirect_uri: grant.redirectUri,
        code_verifier: grant.verifier,
      }),
    refresh: (app: ConnectableGithubApp, refreshToken: string) =>
      ask(app, { grant_type: 'refresh_token', refresh_token: refreshToken }),
  };
}

export type UserAuthorization = ReturnType<typeof createUserAuthorization>;

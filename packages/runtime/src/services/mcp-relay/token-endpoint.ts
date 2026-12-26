/**
 * One request to an authorization server's token endpoint (RFC 6749), for a
 * sign-in to an MCP server and for its renewals. Nothing of a request or an
 * answer but the server's own error text leaves this file in a message.
 */

import { errorMessage } from '@funny/shared/errors';
import { err, ok, type Result } from 'neverthrow';
import { z } from 'zod';

/** `fetch` behind the SSRF guard (`safeFetch`); tests pass their own. */
export type OutboundFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Shorter than the lease of a renewal (30 s on the server). */
const TIMEOUT_MS = 10_000;

const tokensSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).nullish(),
  expires_in: z.coerce.number().positive().nullish().catch(null),
  scope: z.string().nullish(),
});
const refusalSchema = z.object({
  error: z.string(),
  error_description: z.string().optional().catch(undefined),
});

export interface GrantedTokens {
  accessToken: string;
  refreshToken?: string;
  /** ISO 8601. */
  expiresAt?: string;
  scope?: string;
}

export interface TokenError {
  /** `refused`: the server said no. `unreachable`: it could not say; trying later may work. */
  kind: 'refused' | 'unreachable';
  message: string;
}

export async function requestTokens(
  endpoint: string,
  params: Record<string, string | undefined>,
  fetchOut: OutboundFetch,
  now: () => number = Date.now,
): Promise<Result<GrantedTokens, TokenError>> {
  const body = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) if (value) body.set(name, value);

  let response: Response;
  let answer: unknown;
  try {
    response = await fetchOut(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    answer = await response.json().catch(() => null);
  } catch (error) {
    return err({ kind: 'unreachable', message: errorMessage(error) });
  }

  const status = `the authorization server answered ${response.status}`;
  if (!response.ok) {
    const refusal = refusalSchema.safeParse(answer);
    // An OAuth error is a decision about this grant; anything else is an outage.
    if (!refusal.success || response.status >= 500 || response.status === 429) {
      return err({ kind: 'unreachable', message: status });
    }
    const { error, error_description } = refusal.data;
    return err({
      kind: 'refused',
      message: `${status}: ${error}${error_description ? ` (${error_description})` : ''}`,
    });
  }
  const tokens = tokensSchema.safeParse(answer);
  if (!tokens.success) return err({ kind: 'refused', message: `${status} without a token` });
  const { access_token, refresh_token, expires_in, scope } = tokens.data;
  return ok({
    accessToken: access_token,
    ...(refresh_token && { refreshToken: refresh_token }),
    ...(expires_in && { expiresAt: new Date(now() + expires_in * 1000).toISOString() }),
    ...(scope && { scope }),
  });
}

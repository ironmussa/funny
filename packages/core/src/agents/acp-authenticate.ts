/**
 * ACP `authenticate`, for the agents that refuse `session/new` without it
 * (manifest `auth.authenticate`). Shared by the agent process and by model
 * discovery, which both open a session.
 */
import type { ProviderManifest } from '@funny/shared/provider-manifest';
import { err, ok, ResultAsync, type Result } from 'neverthrow';
import { z } from 'zod';

import type { ACPAgentContext, ACPMeta, ACPMethods } from './generic-acp-helpers.js';

const authMetaSchema = z.object({ defaultAuthMethodId: z.string().min(1) });

/**
 * Authenticate with the method the agent named in `initialize`'s
 * `_meta.defaultAuthMethodId`: a login or a key it already holds. An agent that
 * names none is not signed in, and the other methods it lists open a browser,
 * so they are never tried.
 */
export async function authenticateAcpAgent(
  manifest: ProviderManifest,
  agent: ACPAgentContext,
  methods: ACPMethods,
  initMeta: ACPMeta,
): Promise<Result<void, Error>> {
  const { authenticate } = manifest.auth;
  if (!authenticate) return ok(undefined);
  const meta = authMetaSchema.safeParse(initMeta);
  if (!meta.success) return err(new Error(authenticate.notSignedIn));
  return ResultAsync.fromPromise(
    agent.request(methods.agent.authenticate, {
      methodId: meta.data.defaultAuthMethodId,
      _meta: { headless: true },
    }),
    (cause) => {
      // SAFETY: the ACP SDK rejects with Error instances or JSON-RPC error objects
      // that carry `message`; anything else falls back to `String(cause)`.
      const reason = (cause as Error)?.message ?? String(cause);
      return new Error(`${authenticate.notSignedIn} (${reason})`);
    },
  ).map(() => undefined);
}

/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * The signed-in user's Claude, Codex and Grok accounts on their runner. People
 * only: no agent tool reaches these routes (openspec `provider-account-login`).
 */

import type { DomainError } from '@funny/shared/errors';
import { PROVIDER_KEY_REGISTRY } from '@funny/shared/models';
import { isAccountProvider } from '@funny/shared/provider-account';
import type { Context, Hono } from 'hono';
import type { ResultAsync } from 'neverthrow';
import { z } from 'zod';

import {
  createProviderAccountService,
  type AccountTarget,
  type ProviderAccountService,
} from '../services/provider-account/service.js';
import { getServices } from '../services/service-registry.js';
import type { HonoEnv } from '../types/hono-env.js';
import { resultToResponse } from '../utils/result-response.js';

const signInBodySchema = z.object({ profileId: z.string().optional() });
const codeBodySchema = z.object({ profileId: z.string().optional(), code: z.string().max(4096) });

async function hasStoredKey(userId: string, provider: string): Promise<boolean> {
  const keys = PROVIDER_KEY_REGISTRY.filter(
    (key) => key.envVar && key.requiredByProviders?.includes(provider),
  );
  const stored = await Promise.all(
    keys.map((key) => getServices().profile.getProviderKey(userId, key.id)),
  );
  return stored.some(Boolean);
}

async function targetOf(
  c: Context<HonoEnv>,
  profileId?: string,
): Promise<AccountTarget | Response> {
  const userId = c.get('userId');
  if (!userId) return c.json({ error: 'Unauthorized' }, 401);
  const provider = c.req.param('provider') ?? '';
  if (!isAccountProvider(provider)) return c.json({ error: 'Unknown provider' }, 404);
  return {
    userId,
    provider,
    profileId: profileId || undefined,
    projectId: c.req.query('projectId') || undefined,
    hasStoredKey: await hasStoredKey(userId, provider),
  };
}

async function bodyOf<T>(c: Context<HonoEnv>, schema: z.ZodType<T>): Promise<T | Response> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  return parsed.success ? parsed.data : c.json({ error: 'Invalid body' }, 400);
}

export function registerProviderAccountRoutes(
  app: Hono<HonoEnv>,
  accounts: ProviderAccountService = createProviderAccountService(),
): void {
  const base = '/api/system/providers/:provider/account';

  app.get(base, async (c) => {
    const target = await targetOf(c, c.req.query('profileId'));
    if (target instanceof Response) return target;
    return resultToResponse(c, await accounts.status(target));
  });

  /** A POST that names its account in the body. */
  const postAccount = <T>(
    action: string,
    run: (target: AccountTarget) => ResultAsync<T, DomainError>,
    status?: 202,
  ) =>
    app.post(`${base}/${action}`, async (c) => {
      const body = await bodyOf(c, signInBodySchema);
      if (body instanceof Response) return body;
      const target = await targetOf(c, body.profileId);
      if (target instanceof Response) return target;
      return resultToResponse(c, await run(target), status);
    });

  postAccount('sign-out', (target) => accounts.signOut(target));
  postAccount('sign-in', (target) => accounts.startSignIn(target), 202);

  app.get(`${base}/sign-in`, async (c) => {
    const target = await targetOf(c, c.req.query('profileId'));
    if (target instanceof Response) return target;
    return c.json({ attempt: accounts.signIn(target) });
  });

  app.post(`${base}/sign-in/code`, async (c) => {
    const body = await bodyOf(c, codeBodySchema);
    if (body instanceof Response) return body;
    const target = await targetOf(c, body.profileId);
    if (target instanceof Response) return target;
    return resultToResponse(c, await accounts.submitCode(target, body.code));
  });

  app.delete(`${base}/sign-in`, async (c) => {
    const target = await targetOf(c, c.req.query('profileId'));
    if (target instanceof Response) return target;
    accounts.cancelSignIn(target);
    return c.json({ ok: true });
  });
}

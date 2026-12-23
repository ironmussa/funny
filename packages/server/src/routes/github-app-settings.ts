/**
 * GitHub's App manifest callback (sandbox-github-app-tokens), admin only:
 *
 *   GET /api/settings/github-app/callback   GitHub returns here with a code
 *
 * It stays REST because GitHub redirects the admin's browser here. That
 * redirect is a cross-site navigation, so the `SameSite=Strict` session cookie
 * is not sent: like the MCP OAuth callback, the route is public and the
 * single-use `state` (minted for an admin's session by `githubApp.startManifest`)
 * is the credential. Its admin must still be an admin. The rest of
 * the App's settings (status, accounts, starting the flow, disconnecting) are
 * the `githubApp` tRPC procedures (`trpc/ports/github-app.ts`), which also
 * describes the flow.
 */

import { createGithubFetch, githubAppInstallUrl, type GithubFetch } from '@funny/core/github-app';
import { user } from '@funny/shared/db/schema-sqlite';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';

import { db } from '../db/index.js';
import { audit } from '../lib/audit.js';
import { log } from '../lib/logger.js';
import type { ServerEnv } from '../lib/types.js';
import { userRoleSchema } from '../lib/types.js';
import { saveGithubApp, type StoredGithubApp } from '../services/github-app/app-config.js';
import { CONNECT_CALLBACK_PATH } from '../services/github-app/trips.js';
import { defaultGithubAppDeps, type GithubAppDeps } from '../trpc/ports/github-app.js';

/** Production: the user's current role, read from Better Auth's `user` table. */
async function isAdminInDb(userId: string): Promise<boolean> {
  const [row] = await db.select({ role: user.role }).from(user).where(eq(user.id, userId));
  return userRoleSchema.parse(row?.role) === 'admin';
}

/** GitHub's answer to a manifest code. An App without a webhook has a null secret. */
const createdAppSchema = z.object({
  id: z.number().int(),
  slug: z.string().min(1),
  pem: z.string().min(1),
  owner: z.object({ login: z.string().min(1) }),
  webhook_secret: z.string().min(1).nullish(),
  client_id: z.string().min(1).nullish(),
  client_secret: z.string().min(1).nullish(),
});

/** Exchange GitHub's one-time manifest code for the new App, or null on any failure. */
async function convertManifest(github: GithubFetch, code: string): Promise<StoredGithubApp | null> {
  try {
    const res = await github(`/app-manifests/${encodeURIComponent(code)}/conversions`, {
      method: 'POST',
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const app = createdAppSchema.parse(await res.json());
    return {
      appId: String(app.id),
      slug: app.slug,
      owner: app.owner.login,
      privateKey: app.pem,
      webhookSecret: app.webhook_secret ?? undefined,
      clientId: app.client_id ?? undefined,
      clientSecret: app.client_secret ?? undefined,
    };
  } catch (error) {
    log.error('GitHub App manifest conversion failed', {
      namespace: 'github-app',
      error: String(error),
    });
    return null;
  }
}

export function createGithubAppSettingsRoutes(
  deps: GithubAppDeps & { isAdmin?: (userId: string) => Promise<boolean> },
) {
  const github = createGithubFetch({ fetch: deps.fetch, api: deps.api, userAgent: 'funny' });
  const isAdmin = deps.isAdmin ?? isAdminInDb;
  const routes = new Hono<ServerEnv>();

  routes.get('/callback', async (c) => {
    const code = c.req.query('code');
    const state = c.req.query('state');
    if (!code || !state) return c.json({ error: 'Invalid callback' }, 400);
    const flow = await deps.trips.finish(state);
    if (flow?.kind !== 'create-app')
      return c.json({ error: 'Unknown, used or expired state' }, 400);
    if (!(await isAdmin(flow.userId))) {
      audit({
        action: 'authz.cross_tenant_refused',
        actorId: flow.userId,
        detail:
          'GitHub App manifest callback — the flow was started by a user who is no longer an admin',
        meta: { path: new URL(c.req.url).pathname, method: c.req.method },
      });
      return c.json({ error: 'Forbidden: admin required' }, 403);
    }
    const origin = flow.origin;
    // The page that ends every trip to GitHub says what went wrong.
    const failed = () => c.redirect(`${origin}${CONNECT_CALLBACK_PATH}?error=app_not_created`);

    const app = await convertManifest(github, code);
    if (!app) return failed();
    const stored = await saveGithubApp(deps.store, { ...app, origin });
    if (stored.isErr()) return failed();
    await deps.connections.removeOtherApps(app.appId);
    log.info('GitHub App connected', {
      namespace: 'github-app',
      appId: app.appId,
      slug: app.slug,
      owner: app.owner,
    });
    // Straight on to installing it, which also asks for the admin's own
    // authorization: one trip to GitHub instead of three.
    const next = await deps.trips.begin({ ...flow, kind: 'install', installed: true });
    return c.redirect(`${githubAppInstallUrl(app.slug)}?state=${next}`);
  });

  return routes;
}

export function githubAppSettingsRoutes() {
  return createGithubAppSettingsRoutes(defaultGithubAppDeps());
}

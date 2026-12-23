import { afterAll, describe, expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ApiPorts } from '@funny/api';
import { Hono } from 'hono';

import type { ServerEnv, UserRole } from '../../lib/types.js';
import { fakeFetch } from '../helpers/builders-routes.js';
import { memoryTripStorage } from '../services/github-app/helpers.js';

// The stored App's key is encrypted with the keyring: keep it out of ~/.funny.
const dataDir = mkdtempSync(join(tmpdir(), 'funny-github-app-routes-'));
process.env.FUNNY_DATA_DIR = dataDir;
afterAll(() => rmSync(dataDir, { recursive: true, force: true }));

const { createGithubAppSettingsRoutes } = await import('../../routes/github-app-settings.js');
const { createGithubAppPort } = await import('../../trpc/ports/github-app.js');
const { createTrips } = await import('../../services/github-app/trips.js');
const { mountTrpc } = await import('../../trpc/mount.js');
const { authzPort } = await import('../../trpc/ports/authz.js');

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const ORIGIN = 'https://funny.example.com';

function setup(
  opts: {
    env?: Record<string, string>;
    conversion?: () => Response;
    token?: string | null;
    users?: number;
    projectRepo?: string | null;
    hiddenProject?: string;
    github?: (path: string, auth: string | null) => Response | undefined;
  } = {},
) {
  const data = new Map<string, string>();
  const store = {
    get: async (k: string) => data.get(k) ?? null,
    set: async (k: string, v: string) => void data.set(k, v),
    delete: async (k: string) => void data.delete(k),
  };
  let clock = Date.parse('2026-11-10T12:00:00Z');
  const conversions: string[] = [];
  const trips = memoryTripStorage();
  /** The App whose connections stayed at each change of App (null: none). */
  const keptConnectionsOf: (string | null)[] = [];
  const admins = new Set(['admin-1', 'admin-2']);
  const deps = {
    store,
    isAdmin: async (userId: string) => admins.has(userId),
    env: opts.env ?? {},
    api: 'https://api.example',
    trips: createTrips(trips, () => clock),
    connections: {
      removeOtherApps: async (appId: string | null) => void keptConnectionsOf.push(appId),
    },
    githubToken: async () => opts.token ?? null,
    projectRepo: async () => opts.projectRepo ?? null,
    userCount: async () => opts.users ?? 1,
    fetch: fakeFetch(async (url, init) => {
      if (!url.includes('/app-manifests/')) {
        const auth = new Headers(init?.headers).get('authorization');
        return (
          opts.github?.(url.replace('https://api.example', ''), auth) ??
          new Response('{}', { status: 404 })
        );
      }
      conversions.push(url);
      return (
        opts.conversion?.() ??
        new Response(
          JSON.stringify({
            id: 42,
            slug: 'funny-acme',
            pem: privateKey,
            owner: { login: 'acme' },
            client_id: 'Iv1.acme',
            client_secret: 'client-secret-of-acme',
          }),
          { status: 201 },
        )
      );
    }),
  };
  const routes = createGithubAppSettingsRoutes(deps);
  const appFor = (userId: string, role: UserRole) => {
    const app = new Hono<ServerEnv>();
    app.use('*', async (c, next) => {
      c.set('userId', userId);
      c.set('userRole', role);
      await next();
    });
    app.route('/api/settings/github-app', routes);
    // Status, accounts, the manifest start and disconnect are tRPC procedures.
    mountTrpc(app, (c) => {
      const ports: Pick<ApiPorts, 'githubApp' | 'authz'> = {
        githubApp: createGithubAppPort(deps, c.req.header('origin')),
        authz: {
          ...authzPort,
          projectAccess: async (_capability, projectId) =>
            projectId === opts.hiddenProject ? { status: 404, message: 'Project not found' } : null,
        },
      };
      // SAFETY: this suite only calls `githubApp.*` procedures, which reach no other port.
      return ports as ApiPorts;
    });
    return app;
  };
  // GitHub's redirect back is cross-site: the SameSite=Strict session cookie is
  // not sent, so the callback runs with no session at all.
  const anonymous = new Hono<ServerEnv>();
  anonymous.route('/api/settings/github-app', routes);
  return {
    data,
    trips: trips.data,
    keptConnectionsOf,
    conversions,
    admins,
    anonymous,
    admin: appFor('admin-1', 'admin'),
    appFor,
    advance: (ms: number) => (clock += ms),
  };
}

/** A `githubApp.<name>` query; answers `{ status, body }` with the procedure's data as body. */
const query = async (app: Hono<ServerEnv>, name: string, input?: unknown) => {
  const search = input === undefined ? '' : `?input=${encodeURIComponent(JSON.stringify(input))}`;
  const res = await app.request(`http://server/api/trpc/githubApp.${name}${search}`);
  const json = await res.json();
  return { status: res.status, body: json.result?.data ?? json };
};
const mutate = async (app: Hono<ServerEnv>, name: string, input?: unknown, origin = ORIGIN) => {
  const res = await app.request(`http://server/api/trpc/githubApp.${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: input === undefined ? undefined : JSON.stringify(input),
  });
  const json = await res.json();
  return { status: res.status, body: json.result?.data ?? json };
};
const status = (app: Hono<ServerEnv>) => query(app, 'status');
const accounts = (app: Hono<ServerEnv>) => query(app, 'accounts');
const start = (
  app: Hono<ServerEnv>,
  body: unknown = { target: 'org', org: 'acme' },
  origin = ORIGIN,
) => mutate(app, 'startManifest', body, origin);
const disconnect = (app: Hono<ServerEnv>) => mutate(app, 'disconnect');
const connectExisting = (app: Hono<ServerEnv>, body: unknown) =>
  mutate(app, 'connectExisting', body);
/** GitHub's `GET /app` for App 77, owned by the `goliiive` organization. */
const existingApp = (path: string, auth: string | null) =>
  path === '/app' && auth?.startsWith('Bearer ')
    ? new Response(
        JSON.stringify({
          id: 77,
          client_id: 'Iv1.goliiive',
          slug: 'funny-localhost-1',
          owner: { login: 'goliiive' },
        }),
      )
    : undefined;
const callback = (app: Hono<ServerEnv>, state: string, code = 'abc') =>
  app.request(`http://server/api/settings/github-app/callback?code=${code}&state=${state}`);

describe('GitHub App settings', () => {
  test("the settings link is under the organization that owns the App, or the admin's own", async () => {
    const settingsUrlFor = async (type: string) => {
      const { admin, anonymous } = setup({
        github: (path) =>
          path === '/app'
            ? Response.json({ permissions: {}, owner: { login: 'acme', type } })
            : undefined,
      });
      await callback(anonymous, (await start(admin)).body.state);
      return (await status(admin)).body.settingsUrl;
    };
    expect(await settingsUrlFor('Organization')).toBe(
      'https://github.com/organizations/acme/settings/apps/funny-acme',
    );
    expect(await settingsUrlFor('User')).toBe('https://github.com/settings/apps/funny-acme');
  });

  test('non-admins are refused everywhere', async () => {
    const { appFor } = setup();
    const user = appFor('u-1', 'user');
    expect((await status(user)).status).toBe(403);
    expect((await start(user)).status).toBe(403);
    expect((await accounts(user)).status).toBe(403);
    expect((await disconnect(user)).status).toBe(403);
    expect((await connectExisting(user, { appId: '77', privateKey })).status).toBe(403);
  });

  test('not connected', async () => {
    const { admin } = setup();
    expect((await status(admin)).body).toEqual({ configured: false, source: 'none' });
  });

  test('the manifest targets the organization, has the sandbox permissions, webhook hook_attributes, and redirects back', async () => {
    const { admin } = setup();
    const { body } = await start(admin);
    expect(body.action).toBe(
      `https://github.com/organizations/acme/settings/apps/new?state=${body.state}`,
    );
    const manifest = JSON.parse(body.manifest);
    expect(manifest.redirect_url).toBe(`${ORIGIN}/api/settings/github-app/callback`);
    // Installing also asks for the admin's own authorization, back on one page.
    expect(manifest.callback_urls).toEqual([`${ORIGIN}/github/callback`]);
    expect(manifest.request_oauth_on_install).toBe(true);
    expect(manifest.setup_url).toBeUndefined();
    expect(manifest.hook_attributes).toEqual({
      url: `${ORIGIN}/api/webhooks/github`,
      active: true,
    });
    expect(manifest.default_events).toEqual([
      'issues',
      'pull_request',
      'check_suite',
      'issue_comment',
    ]);
    expect(manifest.public).toBe(false);
    expect(manifest.default_permissions.contents).toBe('write');
    expect(manifest.default_permissions.administration).toBeUndefined();
  });

  test('the App name is unique, valid and at most 34 characters', async () => {
    const { admin } = setup();
    const nameFor = async (origin: string): Promise<string> =>
      JSON.parse((await start(admin, { target: 'user' }, origin)).body.manifest).name;
    const first = await nameFor('http://localhost:5173');
    expect(first).toMatch(/^funny-localhost-[0-9a-f]{4}$/);
    expect(await nameFor('http://localhost:5173')).not.toBe(first);
    const long = await nameFor(`https://${'a'.repeat(60)}.example.com`);
    expect(long).toHaveLength(34);
    expect(long).toMatch(/^funny-a+-[0-9a-f]{4}$/);
    expect(await nameFor('http://[::1]:3001')).toMatch(/^funny-1-[0-9a-f]{4}$/);
  });

  test('the App is public by default only when the server has other users', async () => {
    const isPublic = async (
      users: number,
      body: { target: string; public?: boolean } = { target: 'user' },
    ) => {
      const { admin } = setup({ users });
      return JSON.parse((await start(admin, body)).body.manifest).public;
    };
    expect(await isPublic(1)).toBe(false);
    expect(await isPublic(3)).toBe(true);
    expect(await isPublic(3, { target: 'user', public: false })).toBe(false);
  });

  test('accounts: proposes the owner of the project repository, asked without a token', async () => {
    const proposedFor = async (answer: () => Response, projectRepo: string | null = 'acme/app') => {
      const asked: [string, string | null][] = [];
      const { admin } = setup({
        projectRepo,
        github: (path, auth) => {
          if (!path.startsWith('/users/')) return undefined;
          asked.push([path, auth]);
          return answer();
        },
      });
      const { body } = await query(admin, 'accounts', { projectId: 'p1' });
      return { proposed: body.proposed, asked };
    };
    const org = await proposedFor(() => Response.json({ login: 'Acme', type: 'Organization' }));
    expect(org).toEqual({
      proposed: { login: 'Acme', type: 'org' },
      asked: [['/users/acme', null]],
    });
    const person = await proposedFor(() => Response.json({ login: 'acme', type: 'User' }));
    expect(person.proposed).toEqual({ login: 'acme', type: 'user' });
    expect((await proposedFor(() => new Response('{}', { status: 500 }))).proposed).toBeNull();
    const noRepo = await proposedFor(() => Response.json({}), null);
    expect(noRepo).toEqual({ proposed: null, asked: [] });
  });

  test('accounts: a project the admin cannot see is refused', async () => {
    const { admin } = setup({ projectRepo: 'acme/app', hiddenProject: 'p-hidden' });
    expect((await query(admin, 'accounts', { projectId: 'p-hidden' })).status).toBe(404);
  });

  test('the callback stores the App, sends the admin on to install it, and the status shows it', async () => {
    const { admin, anonymous, data, keptConnectionsOf } = setup();
    const { state } = (await start(admin)).body;
    const res = await callback(anonymous, state);
    expect(res.status).toBe(302);
    // Installing goes on with a trip of its own, which ends in the admin's authorization.
    expect(res.headers.get('location')).toMatch(
      /^https:\/\/github\.com\/apps\/funny-acme\/installations\/new\?state=[\w-]{32}$/,
    );
    const atRest = JSON.stringify([...data.values()]);
    expect(atRest).not.toContain('PRIVATE KEY');
    expect(atRest).not.toContain('client-secret-of-acme');

    const connected = (await status(admin)).body;
    expect(connected).toMatchObject({
      configured: true,
      source: 'database',
      appId: '42',
      slug: 'funny-acme',
      owner: 'acme',
      userConnections: true,
      createdOrigin: ORIGIN,
    });
    expect(JSON.stringify(connected)).not.toContain('PRIVATE KEY');
    expect(JSON.stringify(connected)).not.toContain('client-secret-of-acme');

    await disconnect(admin);
    expect((await status(admin)).body).toMatchObject({ configured: false });
    // Connections through another App ended with the new one, and every one with the disconnect.
    expect(keptConnectionsOf).toEqual(['42', null]);
  });

  test('the status names the permissions the App lacks, read as the App', async () => {
    const sandboxSet = {
      contents: 'write',
      pull_requests: 'write',
      issues: 'write',
      workflows: 'write',
      actions: 'read',
      checks: 'read',
      statuses: 'read',
      metadata: 'read',
    };
    const auths: Array<string | null> = [];
    const statusWith = async (permissions: Record<string, string> | null) => {
      const { admin, anonymous } = setup({
        github: (path, auth) => {
          if (path !== '/app') return undefined;
          auths.push(auth);
          return permissions
            ? new Response(JSON.stringify({ permissions }), { status: 200 })
            : new Response('{}', { status: 500 });
        },
      });
      const { state } = (await start(admin)).body;
      await callback(anonymous, state);
      return (await status(admin)).body;
    };

    // An App created before the factory needed to publish its check and its review status.
    expect((await statusWith(sandboxSet)).missingPermissions).toEqual([
      'actions: write',
      'checks: write',
      'statuses: write',
    ]);
    // One created for the regression proof, before the review gate.
    expect((await statusWith({ ...sandboxSet, checks: 'write' })).missingPermissions).toEqual([
      'actions: write',
      'statuses: write',
    ]);
    // One created before the factory re-ran checks a GitHub limit blocked.
    expect(
      (await statusWith({ ...sandboxSet, checks: 'write', statuses: 'write' })).missingPermissions,
    ).toEqual(['actions: write']);
    expect(
      (await statusWith({ ...sandboxSet, actions: 'write', checks: 'write', statuses: 'write' }))
        .missingPermissions,
    ).toEqual([]);
    // GitHub could not be asked: the screen says nothing.
    expect((await statusWith(null)).missingPermissions).toBeUndefined();

    // The App has the permission, but one installation has not accepted it yet.
    const full = { ...sandboxSet, actions: 'write', checks: 'write', statuses: 'write' };
    const { admin, anonymous } = setup({
      github: (path) => {
        if (path === '/app') return new Response(JSON.stringify({ permissions: full }));
        if (path !== '/app/installations?per_page=100') return undefined;
        return new Response(
          JSON.stringify([
            { account: { login: 'acme' }, permissions: sandboxSet },
            { account: { login: 'alice' }, permissions: full },
          ]),
        );
      },
    });
    await callback(anonymous, (await start(admin)).body.state);
    expect((await status(admin)).body).toMatchObject({
      missingPermissions: [],
      pendingInstallations: ['acme'],
    });
    // Asked as the App (its JWT), never with a user's token.
    expect(auths.every((auth) => auth?.startsWith('Bearer ey'))).toBe(true);
  });

  test('a malformed installation does not hide the other installations', async () => {
    const full = {
      contents: 'write',
      pull_requests: 'write',
      issues: 'write',
      workflows: 'write',
      actions: 'write',
      checks: 'write',
      statuses: 'write',
      metadata: 'read',
    };
    const { admin, anonymous } = setup({
      github: (path) => {
        if (path === '/app') return new Response(JSON.stringify({ permissions: full }));
        if (path !== '/app/installations?per_page=100') return undefined;
        return new Response(
          JSON.stringify([
            { account: { login: 42 }, permissions: { contents: 'read' } },
            { account: 'acme', permissions: { contents: 'read' } },
            { account: { login: 'bob' }, permissions: { contents: 'read' } },
            { account: { login: 'alice' }, permissions: full },
          ]),
        );
      },
    });
    await callback(anonymous, (await start(admin)).body.state);
    expect((await status(admin)).body).toMatchObject({
      missingPermissions: [],
      pendingInstallations: ['unknown account', 'unknown account', 'bob'],
    });
  });

  test('an unknown, reused or expired state, or a demoted admin, stores nothing and calls GitHub never', async () => {
    const { admin, admins, anonymous, conversions, data, trips, advance } = setup();
    expect((await callback(anonymous, 'u'.repeat(32))).status).toBe(400);

    const first = (await start(admin)).body.state;
    expect((await callback(anonymous, first)).status).toBe(302);
    expect((await callback(anonymous, first)).status).toBe(400);

    const demoted = (await start(admin)).body.state;
    admins.delete('admin-1');
    expect((await callback(anonymous, demoted)).status).toBe(403);
    admins.add('admin-1');

    const late = (await start(admin)).body.state;
    advance(11 * 60 * 1000);
    expect((await callback(anonymous, late)).status).toBe(400);

    expect(conversions).toHaveLength(1);
    // Only the installation the first callback went on to is left.
    expect(trips.size).toBe(1);
    expect([...data.keys()].some((k) => k.includes('trip'))).toBe(false);
  });

  test('accounts: the personal account and the organizations the admin administers', async () => {
    const auths: (string | null)[] = [];
    const { admin } = setup({
      token: 'ghp_admin',
      github: (path, auth) => {
        auths.push(auth);
        if (path === '/user') return Response.json({ login: 'octo' });
        if (path.startsWith('/user/memberships/orgs')) {
          return Response.json([
            { role: 'admin', organization: { login: 'acme' } },
            { role: 'member', organization: { login: 'not-mine' } },
          ]);
        }
      },
    });
    expect((await accounts(admin)).body).toMatchObject({
      hasToken: true,
      accounts: [
        { login: 'octo', type: 'user' },
        { login: 'acme', type: 'org' },
      ],
    });
    expect(auths).toEqual(['Bearer ghp_admin', 'Bearer ghp_admin']);
  });

  test('accounts: a token without org access still offers the personal account', async () => {
    const { admin } = setup({
      token: 'ghp_admin',
      github: (path) =>
        path === '/user' ? Response.json({ login: 'octo' }) : new Response('{}', { status: 403 }),
    });
    expect((await accounts(admin)).body).toMatchObject({
      hasToken: true,
      accounts: [{ login: 'octo', type: 'user' }],
    });
  });

  test('accounts: no token or a refused token lists nothing', async () => {
    const none = setup();
    expect((await accounts(none.admin)).body).toMatchObject({ hasToken: false, accounts: [] });

    const refused = setup({ token: 'ghp_bad', github: () => new Response('{}', { status: 401 }) });
    expect((await accounts(refused.admin)).body).toMatchObject({ hasToken: true, accounts: [] });
  });

  test('configured through server variables: status says so and no new App can be started', async () => {
    const { admin } = setup({
      env: { GITHUB_APP_ID: '5690396', GITHUB_APP_PRIVATE_KEY: privateKey },
    });
    expect((await status(admin)).body).toMatchObject({
      configured: true,
      source: 'environment',
      appId: '5690396',
    });
    expect((await start(admin)).status).toBe(409);
  });

  test('a failed conversion sends the admin back with an error and stores nothing', async () => {
    const { admin, data } = setup({ conversion: () => new Response('{}', { status: 404 }) });
    const { state } = (await start(admin)).body;
    const res = await callback(admin, state);
    expect(res.headers.get('location')).toBe(`${ORIGIN}/github/callback?error=app_not_created`);
    expect(data.has('github_app')).toBe(false);
  });

  test('an existing App is checked with GitHub, stored with its key encrypted, and shown', async () => {
    const { admin, data } = setup({ github: existingApp });
    const res = await connectExisting(admin, { appId: '77', privateKey });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      configured: true,
      source: 'database',
      appId: '77',
      slug: 'funny-localhost-1',
      owner: 'goliiive',
      installUrl: 'https://github.com/apps/funny-localhost-1/installations/new',
    });
    expect(JSON.stringify(res.body)).not.toContain('PRIVATE KEY');
    expect(JSON.stringify([...data.values()])).not.toContain('PRIVATE KEY');
    expect((await status(admin)).body).toMatchObject({ appId: '77', slug: 'funny-localhost-1' });
  });

  test('an existing App key pasted as one line with \\n escapes is accepted', async () => {
    const { admin } = setup({ github: existingApp });
    const oneLine = privateKey.trim().replace(/\n/g, '\\n');
    expect((await connectExisting(admin, { appId: '77', privateKey: oneLine })).status).toBe(200);
  });

  test('an existing App GitHub refuses, of another ID, or with a non-PEM key stores nothing', async () => {
    const refused = setup({ github: () => new Response('{}', { status: 401 }) });
    expect((await connectExisting(refused.admin, { appId: '77', privateKey })).status).toBe(400);
    expect(refused.data.size).toBe(0);

    const other = setup({ github: existingApp });
    expect((await connectExisting(other.admin, { appId: '78', privateKey })).status).toBe(400);
    expect(other.data.size).toBe(0);

    const notPem = setup({ github: existingApp });
    const res = await connectExisting(notPem.admin, { appId: '77', privateKey: 'not a key' });
    expect(res.status).toBe(400);
    expect(notPem.data.size).toBe(0);

    const badId = setup({ github: existingApp });
    expect((await connectExisting(badId.admin, { appId: 'abc', privateKey })).status).toBe(400);
  });

  test('an existing App cannot be checked while GitHub is down: 502, nothing stored', async () => {
    const { admin, data } = setup({ github: () => new Response('{}', { status: 503 }) });
    expect((await connectExisting(admin, { appId: '77', privateKey })).status).toBe(502);
    expect(data.size).toBe(0);
  });

  test('a client secret turns on user connections, also for the App already connected', async () => {
    const { admin, data } = setup({ github: existingApp });
    const plain = await connectExisting(admin, { appId: '77', privateKey });
    expect(plain.body.userConnections).toBe(false);

    const res = await connectExisting(admin, { appId: '77', clientSecret: 'secret-of-goliiive' });
    expect(res.body).toMatchObject({ appId: '77', userConnections: true });
    expect(JSON.stringify(res.body)).not.toContain('secret-of-goliiive');
    expect(JSON.stringify([...data.values()])).not.toContain('secret-of-goliiive');

    // Without a key, only the connected App can be changed.
    const other = await connectExisting(admin, { appId: '78', clientSecret: 'x' });
    expect(other.status).toBe(400);
  });

  test('an existing App cannot replace one configured through server variables', async () => {
    const { admin, data } = setup({
      env: { GITHUB_APP_ID: '5690396', GITHUB_APP_PRIVATE_KEY: privateKey },
      github: existingApp,
    });
    expect((await connectExisting(admin, { appId: '77', privateKey })).status).toBe(409);
    expect(data.size).toBe(0);
  });
});

/**
 * Connecting a user to GitHub through the deployment's App (openspec
 * github-app-one-click-connect, tasks 3.2 and 5.1), over the `githubConnection`
 * procedures, the migrated database and a fake GitHub that plays the pages the
 * browser visits.
 */
import { beforeEach, describe, expect, test } from 'bun:test';
import { createHash, generateKeyPairSync } from 'node:crypto';

import type { ApiPorts } from '@funny/api';
import type { GithubConnectionStatus } from '@funny/shared/contracts/github-connection';
import { Hono } from 'hono';
import { okAsync } from 'neverthrow';

import type { ServerEnv } from '../../../lib/types.js';
import type { GithubAppConfig } from '../../../services/github-app/app-config.js';
import type { ConnectionStore } from '../../../services/github-app/connections.js';
import { fakeFetch } from '../../helpers/builders-services.js';
import { memoryTripStorage, useTemporaryKeyring, useTestDb } from './helpers.js';

useTemporaryKeyring();
const { createGithubFetch } = await import('@funny/core/github-app');
const { createAppReach } = await import('../../../services/github-app/app-reach.js');
const { createAccessCapToken } = await import('../../../services/github-app/access-cap-token.js');
const { createConnectionStore } = await import('../../../services/github-app/connections.js');
const { createGithubConnect } = await import('../../../services/github-app/connect.js');
const { createGithubAppTokenIssuer } = await import('../../../services/github-app/token-issuer.js');
const { createTrips, returnPath } = await import('../../../services/github-app/trips.js');
const { createUserAuthorization } =
  await import('../../../services/github-app/user-authorization.js');
const { createUserConnections } = await import('../../../services/github-app/user-connection.js');
const { createGithubConnectionPort } = await import('../../../trpc/ports/github-connection.js');
const { mountTrpc } = await import('../../../trpc/mount.js');
const { authzPort } = await import('../../../trpc/ports/authz.js');

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const ORIGIN = 'https://funny.example.com';
const APP: GithubAppConfig = {
  appId: '42',
  privateKey,
  slug: 'funny-acme',
  owner: 'acme',
  clientId: 'Iv1.acme',
  clientSecret: 'client-secret',
  source: 'database',
};

/** GitHub as far as these tests go: one App owned by the `acme` organization. */
class FakeGithub {
  /** Repositories the App is installed on. */
  covered = new Set<string>();
  isPublic = false;
  down = false;
  /** Access token → GitHub login; a token missing here is refused (401). */
  sessions = new Map<string, string>();
  readonly requests: string[] = [];
  private codes = new Map<string, { login: string; challenge: string; redirect: string }>();
  private issued = 0;

  /** The user presses Authorize on the page at `url`; what GitHub sends the browser back with. */
  authorize(url: string, login: string) {
    const page = new URL(url);
    expect(page.origin + page.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(page.searchParams.get('client_id')).toBe('Iv1.acme');
    expect(page.searchParams.get('code_challenge_method')).toBe('S256');
    const code = `code-${++this.issued}`;
    this.codes.set(code, {
      login,
      challenge: page.searchParams.get('code_challenge') ?? '',
      redirect: page.searchParams.get('redirect_uri') ?? '',
    });
    return { code, state: page.searchParams.get('state') ?? '' };
  }

  readonly fetch = fakeFetch(async (url, init) => {
    if (this.down) return new Response('{}', { status: 502 });
    const { pathname, host } = new URL(url);
    this.requests.push(pathname);
    if (host === 'github.com') return this.exchange(JSON.parse(String(init?.body)));
    const auth = new Headers(init?.headers).get('authorization');
    const answer = this.api(pathname, auth);
    return answer ? Response.json(answer) : new Response('{}', { status: this.refusal(auth) });
  });

  private refusal(auth: string | null): number {
    return auth?.startsWith('Bearer ghu_') && !this.sessions.has(auth.slice(7)) ? 401 : 404;
  }

  private exchange(body: Record<string, string>): Response {
    const grant = this.codes.get(body.code ?? '');
    this.codes.delete(body.code ?? '');
    const challenge = createHash('sha256')
      .update(body.code_verifier ?? '')
      .digest('base64url');
    if (
      !grant ||
      grant.challenge !== challenge ||
      grant.redirect !== body.redirect_uri ||
      body.client_secret !== 'client-secret'
    ) {
      return Response.json({ error: 'bad_verification_code' });
    }
    const token = `ghu_${++this.issued}`;
    this.sessions.set(token, grant.login);
    return Response.json({
      access_token: token,
      expires_in: 28800,
      refresh_token: `ghr_${this.issued}`,
      refresh_token_expires_in: 15768000,
    });
  }

  private api(path: string, auth: string | null): object | null {
    const login = auth ? this.sessions.get(auth.slice(7)) : undefined;
    const accounts = new Set([...this.covered].map((repo) => repo.split('/')[0]));
    if (path === '/app') {
      return { slug: 'funny-acme', owner: { login: 'acme', type: 'Organization' } };
    }
    if (path === '/apps/funny-acme') return this.isPublic ? {} : null;
    if (path === '/user') return login ? { id: login.length, login } : null;
    if (path === '/user/installations') return login ? { total_count: accounts.size } : null;
    const account = /^\/(?:users|orgs)\/([^/]+)\/installation$/.exec(path)?.[1];
    if (account) {
      const manage = `https://github.com/organizations/${account}/settings/installations/9`;
      return accounts.has(account) ? { html_url: manage } : null;
    }
    const repo = /^\/repos\/([^/]+\/[^/]+)(\/installation)?$/.exec(path);
    const name = repo?.[1] ?? '';
    if (repo?.[2]) return this.covered.has(name) ? { id: 9 } : null;
    if (repo) {
      const visible = auth === 'Bearer ghp_pat' || (login && this.covered.has(name));
      return visible ? { full_name: name, permissions: { push: true } } : null;
    }
    if (path === '/app/installations/9/access_tokens') {
      return { token: 'ghs_1', expires_at: '2099-01-01T00:00:00Z' };
    }
    return null;
  }
}

let github: FakeGithub;
let store: ConnectionStore;
let clock: number;
let app: GithubAppConfig | null;
let pats: Record<string, string>;
const trips = memoryTripStorage();
const PROJECT_REPOS = new Map([
  ['p1', 'acme/app'],
  ['p2', 'globex/site'],
]);

/** What a signed-in browser of `userId` gets from the `githubConnection` procedures. */
let as: (
  userId: string,
  role?: 'admin' | 'user',
) => {
  status(projectId?: string): Promise<GithubConnectionStatus>;
  call(
    name: string,
    input?: Record<string, string>,
  ): Promise<{ status: number; data: any; raw: string }>;
};

beforeEach(async () => {
  await useTestDb();
  clock = Date.now();
  github = new FakeGithub();
  store = createConnectionStore(() => clock);
  app = APP;
  pats = {};
  trips.data.clear();
  const rest = { fetch: github.fetch, api: 'https://api.example' };
  const authorization = createUserAuthorization({ fetch: github.fetch, now: () => clock });
  const connections = createUserConnections({
    store,
    authorization,
    app: async () => (app ? { ...app, clientId: 'Iv1.acme', clientSecret: 'client-secret' } : null),
    now: () => clock,
  });
  const issuer = createGithubAppTokenIssuer({
    ...rest,
    app: () => okAsync(app),
    connectionRefused: (token) => connections.tokenRefused(token),
  });
  const connect = createGithubConnect({
    store,
    trips: createTrips(trips, () => clock),
    authorization,
    app: async () => app,
    reach: createAppReach(createGithubFetch(rest)),
    github: createGithubFetch(rest),
    projectRepo: async (_userId, projectId) => PROJECT_REPOS.get(projectId) ?? null,
    capToken: createAccessCapToken({
      projectOwner: async () => null,
      projectToken: async () => null,
      connectionToken: (userId) => connections.accessToken(userId),
      userToken: async (userId) => pats[userId] ?? null,
    }),
    issue: issuer.issue,
  });

  as = (userId, role = 'user') => {
    const server = new Hono<ServerEnv>();
    server.use('*', async (c, next) => {
      c.set('userId', userId);
      c.set('userRole', role);
      await next();
    });
    mountTrpc(server, (c) => {
      const ports: Pick<ApiPorts, 'githubConnection' | 'authz'> = {
        githubConnection: createGithubConnectionPort(connect, c.req.header('origin')),
        authz: {
          ...authzPort,
          projectAccess: async (_capability, projectId) =>
            projectId === 'hidden' ? { status: 404, message: 'Project not found' } : null,
        },
      };
      // SAFETY: this suite only calls `githubConnection.*` procedures.
      return ports as ApiPorts;
    });
    const read = async (res: Response) => {
      const raw = await res.text();
      return { status: res.status, data: JSON.parse(raw).result?.data, raw };
    };
    return {
      async call(name, input = {}) {
        return read(
          await server.request(`http://server/api/trpc/githubConnection.${name}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: ORIGIN },
            body: JSON.stringify(input),
          }),
        );
      },
      async status(projectId) {
        const input = encodeURIComponent(JSON.stringify({ projectId }));
        const res = await read(
          await server.request(`http://server/api/trpc/githubConnection.status?input=${input}`),
        );
        return res.data ?? res.status;
      },
    };
  };
});

const stateIn = (url: string) => new URL(url).searchParams.get('state') ?? '';
const connected = async (userId: string) => (await store.get(userId))?.state ?? null;

/** Authorize as `login` and come back. */
async function authorize(userId: string, url: string, login = userId) {
  return as(userId).call('complete', github.authorize(url, login));
}

describe('the next step', () => {
  test('without an App: an admin creates it, anyone else asks an admin', async () => {
    app = null;
    expect((await as('root', 'admin').status()).step).toBe('create-app');
    // The repository is named, so a project that is not on GitHub is told apart.
    expect(await as('alice').status('p1')).toMatchObject({ step: 'ask-admin', repo: 'acme/app' });
    expect((await as('alice').call('start')).status).toBe(409);
  });

  test('an App without a client secret: a saved token still works, an admin can add the secret', async () => {
    app = { ...APP, clientId: null, clientSecret: null };
    github.covered.add('acme/app');
    expect((await as('root', 'admin').status('p1')).step).toBe('add-client-secret');
    expect((await as('alice').status('p1')).step).toBe('ask-admin');
    pats.alice = 'ghp_pat';
    expect((await as('alice').status('p1')).step).toBe('ready');
  });

  test('a project the caller cannot see answers 404 and starts nothing', async () => {
    expect(await as('alice').status('hidden')).toBe(404 as never);
    expect((await as('alice').call('start', { projectId: 'hidden' })).status).toBe(404);
    expect(trips.data.size).toBe(0);
  });

  test('a repository out of reach never says whether it exists', async () => {
    github.covered.add('acme/other');
    const start = await as('alice').call('start', { projectId: 'p1' });
    await authorize('alice', start.data.url);
    expect(await as('alice').status('p1')).toEqual({
      step: 'choose-repositories',
      login: 'alice',
      connection: 'active',
      repo: 'acme/app',
      manageUrl: 'https://github.com/organizations/acme/settings/installations/9',
    });
    // Chosen there: GitHub does not come back, the next look finds it.
    github.covered.add('acme/app');
    expect((await as('alice').status('p1')).step).toBe('ready');
  });

  test('a private App of another account: its owner must make it public', async () => {
    const start = await as('alice').call('start', { projectId: 'p2' });
    expect(start.data.url).toContain('/login/oauth/authorize');
    await authorize('alice', start.data.url);
    expect(await as('alice').status('p2')).toMatchObject({
      step: 'choose-repositories',
      makePublicUrl: 'https://github.com/organizations/acme/settings/apps/funny-acme/advanced',
    });
    github.isPublic = true;
    const again = await as('alice').call('start', { projectId: 'p2' });
    expect(again.data.url).toStartWith('https://github.com/apps/funny-acme/installations/new?');
  });

  test('GitHub unreachable is an error to try again, not a step', async () => {
    pats.alice = 'ghp_pat';
    github.down = true;
    expect(await as('alice').status('p1')).toBe(502 as never);
  });

  test('revoked on GitHub: the connection ends and Connect comes back', async () => {
    github.covered.add('acme/app');
    const start = await as('alice').call('start', { projectId: 'p1' });
    await authorize('alice', start.data.url);
    github.sessions.clear();
    expect(await as('alice').status('p1')).toMatchObject({
      step: 'authorize',
      connection: 'revoked',
      login: 'alice',
    });
    expect(await connected('alice')).toBe('revoked');
  });
});

describe('the trip', () => {
  test('App not installed: install, then the authorization GitHub passes through, then back', async () => {
    const alice = as('alice');
    const returnTo = '/projects/p1/threads/t1?panel=browser';
    const start = await alice.call('start', { projectId: 'p1', returnTo });
    expect(start.data.url).toStartWith('https://github.com/apps/funny-acme/installations/new?');

    github.covered.add('acme/app');
    // GitHub adds a code of its own, asked for without PKCE: it is not used.
    const installed = await alice.call('complete', {
      code: 'code-of-github',
      state: stateIn(start.data.url),
      setupAction: 'install',
    });
    expect(installed.data.next).toBe('github');
    expect(github.requests).not.toContain('/login/oauth/access_token');

    const done = await authorize('alice', installed.data.url);
    expect(done.data).toEqual({ next: 'done', returnTo });
    expect(done.raw).not.toContain('ghu_');
    expect(await alice.status('p1')).toMatchObject({ step: 'ready', login: 'alice' });
  });

  test('App already on the repository: one authorization', async () => {
    github.covered.add('acme/app');
    const start = await as('alice').call('start', { projectId: 'p1', returnTo: '/factory' });
    const done = await authorize('alice', start.data.url);
    expect(done.data).toEqual({ next: 'done', returnTo: '/factory' });
  });

  test('without a project, a user of an App installed nowhere is sent to install it once', async () => {
    const start = await as('alice').call('start');
    const first = await authorize('alice', start.data.url);
    expect(first.data.url).toStartWith('https://github.com/apps/funny-acme/installations/new?');
    const back = await as('alice').call('complete', {
      state: stateIn(first.data.url),
      setupAction: 'install',
    });
    expect((await authorize('alice', back.data.url)).data).toEqual({
      next: 'done',
      returnTo: '/preferences/github',
    });
  });

  test('an installation started on GitHub, without a state, leads to an authorization of its own', async () => {
    const back = await as('alice').call('complete', { code: 'x', setupAction: 'install' });
    expect(back.data.next).toBe('github');
    expect(await connected('alice')).toBeNull();
    expect((await authorize('alice', back.data.url)).data.next).toBe('done');
    expect(await connected('alice')).toBe('active');
  });

  test('an installation that needs an owner waits, until it is there or the user retries', async () => {
    const alice = as('alice');
    const start = await alice.call('start', { projectId: 'p1' });
    const back = await alice.call('complete', {
      state: stateIn(start.data.url),
      setupAction: 'request',
    });
    await authorize('alice', back.data.url);
    expect((await alice.status('p1')).step).toBe('waiting-approval');
    await alice.call('start', { projectId: 'p1' });
    expect((await alice.status('p1')).step).toBe('choose-repositories');
    github.covered.add('acme/app');
    expect((await alice.status('p1')).step).toBe('ready');
  });

  test('cancelling on GitHub returns to the page and connects nothing', async () => {
    github.covered.add('acme/app');
    const start = await as('alice').call('start', { projectId: 'p1', returnTo: '/factory' });
    const back = await as('alice').call('complete', { state: stateIn(start.data.url) });
    expect(back.data).toEqual({ next: 'done', returnTo: '/factory' });
    expect(await connected('alice')).toBeNull();
  });

  test("another user's, replayed, expired and unknown returns store nothing", async () => {
    github.covered.add('acme/app');
    const begin = async () => {
      const start = await as('mallory').call('start', { projectId: 'p1' });
      return github.authorize(start.data.url, 'mallory');
    };
    // mallory's link, opened by alice.
    expect((await as('alice').call('complete', await begin())).status).toBe(400);

    const used = await begin();
    expect((await as('mallory').call('complete', used)).status).toBe(200);
    await as('mallory').call('disconnect');
    expect((await as('mallory').call('complete', used)).status).toBe(400);

    const late = await begin();
    clock += 11 * 60 * 1000;
    expect((await as('mallory').call('complete', late)).status).toBe(400);

    expect((await as('alice').call('complete', { code: 'x' })).status).toBe(400);
    expect((await as('alice').call('complete', { code: 'x', state: 'u'.repeat(32) })).status).toBe(
      400,
    );
    expect(await connected('alice')).toBeNull();
    expect(await connected('mallory')).toBeNull();
  });

  test('the verifier and the user of a trip are encrypted at rest', async () => {
    await as('alice').call('start', { projectId: 'p1' });
    expect(trips.data.size).toBe(1);
    expect([...trips.data.values()].join()).not.toContain('alice');
  });

  test('disconnecting deletes only the own connection', async () => {
    github.covered.add('acme/app');
    for (const user of ['alice', 'bobby']) {
      const start = await as(user).call('start', { projectId: 'p1' });
      await authorize(user, start.data.url);
    }
    expect((await as('alice').call('disconnect')).data).toEqual({ ok: true });
    expect(await connected('alice')).toBeNull();
    expect(await connected('bobby')).toBe('active');
  });
});

describe('the page to return to', () => {
  test('only a page of this funny is kept', () => {
    for (const path of ['/', '/factory?projects=p1', '/projects/p1/threads/t1#m2']) {
      expect(returnPath(path)).toBe(path);
    }
    for (const path of [
      undefined,
      '',
      'factory',
      'https://evil.example/x',
      '//evil.example/x',
      '/\\evil.example',
      '/a\\b',
      '/a\n//evil.example',
      'javascript:alert(1)',
      '/github/callback?code=x',
      `/${'a'.repeat(600)}`,
    ]) {
      expect(returnPath(path)).toBe('/preferences/github');
    }
  });
});

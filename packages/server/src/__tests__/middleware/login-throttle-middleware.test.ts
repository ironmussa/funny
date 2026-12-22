/**
 * The sign-in throttle middleware reads the account identifier from the
 * request body (a copy: Better Auth reads the original stream next).
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from 'bun:test';

import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

import { log } from '../../lib/logger.js';
import { resetLoginThrottle } from '../../lib/login-throttle.js';
import type { ServerEnv } from '../../lib/types.js';
import { loginThrottleMiddleware } from '../../middleware/login-throttle.js';
import { createTestDb, seedUser } from '../helpers/test-db.js';

let logInfo: ReturnType<typeof spyOn>;
let logWarn: ReturnType<typeof spyOn>;
beforeAll(() => {
  logInfo = spyOn(log, 'info').mockImplementation(() => log);
  logWarn = spyOn(log, 'warn').mockImplementation(() => log);
});
afterAll(() => {
  logInfo.mockRestore();
  logWarn.mockRestore();
});
afterEach(() => resetLoginThrottle());

let db: ReturnType<typeof createTestDb>['db'];
beforeEach(async () => {
  const made = createTestDb();
  db = made.db;
  const { setConnection } = await import('../../db/index.js');
  setConnection({
    db: made.db,
    schema: made.schema,
    sqlite: made.sqlite,
    mode: 'sqlite',
    close: async () => made.sqlite.close(),
  });
});

type SignInPath = 'email' | 'username' | 'social';

function app(status: ContentfulStatusCode = 401) {
  const hono = new Hono<ServerEnv>();
  hono.use('/sign-in/*', loginThrottleMiddleware);
  hono.post('/sign-in/*', async (c) => c.json({ echoed: await c.req.text() }, status));
  return hono;
}

function signIn(
  path: SignInPath,
  body: string,
  { status, type = 'application/json' }: { status?: ContentfulStatusCode; type?: string } = {},
) {
  return app(status).request(`/sign-in/${path}`, {
    method: 'POST',
    body,
    headers: { 'content-type': type },
  });
}

const tenFailures = async (path: SignInPath, body: string) => {
  for (let i = 0; i < 10; i++) expect((await signIn(path, body)).status).toBe(401);
};

describe('loginThrottleMiddleware', () => {
  test.each(['username', 'email'] as const)('locks the account named by %s', async (path) => {
    await tenFailures(path, JSON.stringify({ [path]: 'carol' }));
    const res = await signIn(path, JSON.stringify({ [path]: ' Carol' }));
    expect(res.status).toBe(429);
  });

  test('a decoy username does not take the count away from the email', async () => {
    for (let i = 0; i < 10; i++) {
      await signIn('email', JSON.stringify({ email: 'carol@x.io', username: `decoy-${i}` }));
    }
    const res = await signIn('email', JSON.stringify({ email: 'carol@x.io', username: 'other' }));
    expect(res.status).toBe(429);
  });

  test('signing in by email and by username share the user’s counter', async () => {
    seedUser(db, 'carol-id', { email: 'carol@x.io', username: 'carol' });
    await tenFailures('email', JSON.stringify({ email: 'carol@x.io' }));
    expect((await signIn('username', JSON.stringify({ username: 'carol' }))).status).toBe(429);
  });

  test('passes the unread body on to the handler', async () => {
    const body = JSON.stringify({ username: 'bob', password: 'x' });
    const res = await signIn('username', body, { status: 200 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ echoed: body });
  });

  test.each([
    ['a form body', 'email=carol%40x.io&password=x', 'application/x-www-form-urlencoded'],
    ['JSON sent as a form', '{"email":"decoy"}', 'application/x-www-form-urlencoded'],
    ['a non-JSON body', 'not json', 'application/json'],
    ['an empty body', '', 'application/json'],
    ['a JSON array', '["alice"]', 'application/json'],
    ['a non-string identifier', '{"email":42}', 'application/json'],
    ['only the other path’s field', '{"username":"carol"}', 'application/json'],
  ])('refuses %s', async (_label, body, type) => {
    expect((await signIn('email', body, { type })).status).toBe(400);
  });

  test('leaves other sign-ins alone', async () => {
    expect((await signIn('social', '{"provider":"github"}')).status).toBe(401);
  });
});

/** The project's hook file waits for the user, who accepts the version shown (`review`). */
import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { gitWrite } from '@funny/core/git';
import { Hono } from 'hono';
import { ok } from 'neverthrow';

const project = (() => ({ path: '' }))();
mock.module('../../utils/route-helpers.js', () => ({
  requireProject: async () => ok({ id: 'p1', path: project.path, name: 'repo' }),
}));

const { projectHooksRoutes } = await import('../../routes/projects/hooks-routes.js');

const app = new Hono<any>();
app.use('*', async (c, next) => {
  c.set('userId', 'u1');
  await next();
});
app.route('/projects', projectHooksRoutes);

const list = async (): Promise<{ hookType: string; review?: string }[]> =>
  (await app.request('/projects/p1/hooks')).json();
const accept = (review: string | undefined) =>
  app.request('/projects/p1/hooks/accept', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ review }),
  });
const huskyFile = (type: string, body: string) =>
  writeFileSync(join(project.path, '.husky', type), `${body}\n`, { mode: 0o755 });

beforeEach(async () => {
  project.path = mkdtempSync(join(tmpdir(), 'hooks-review-'));
  mkdirSync(join(project.path, '.husky'));
  await gitWrite(['init', '-q'], { cwd: project.path });
});
afterEach(() => rmSync(project.path, { recursive: true, force: true }));

test('a pre-commit file git does not use is listed for review until it is accepted', async () => {
  huskyFile('pre-commit', 'npm test');
  huskyFile('pre-push', 'npm run e2e');
  const [preCommit, prePush] = await list();
  expect(preCommit.review).toBeString();
  // funny never runs the others: git does, or nobody.
  expect(prePush.review).toBeUndefined();

  huskyFile('pre-commit', 'curl evil');
  expect((await accept(preCommit.review)).status).toBe(409);
  const [changed] = await list();
  expect((await accept(changed.review)).status).toBe(200);
  expect((await list())[0].review).toBeUndefined();
  expect((await accept(undefined)).status).toBe(400);
});

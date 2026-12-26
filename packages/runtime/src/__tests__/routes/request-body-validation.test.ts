/**
 * Malformed JSON bodies on the runner's routes (issue #751): invalid JSON, a
 * body that is not an object, or a field of the wrong type answers 400, never
 * 500, and the project access check still answers first.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { Hono } from 'hono';

import browseRoutes from '../../routes/browse.js';
import { designProjectRoutes } from '../../routes/designs.js';
import filesRoutes from '../../routes/files.js';
import { projectGitRoutes } from '../../routes/projects/git-routes.js';
import { testRoutes } from '../../routes/tests.js';
import { resetServices, setServices } from '../../services/service-registry.js';
import type { HonoEnv } from '../../types/hono-env.js';
import { buildProject, createServiceProviderFake } from '../helpers/builders.js';

let projectDir: string;
let app: Hono<HonoEnv>;

beforeAll(() => {
  projectDir = mkdtempSync(join(tmpdir(), 'funny-body-validation-'));
  mkdirSync(join(projectDir, 'src'));
  const project = buildProject({ id: 'p1', name: 'p', path: projectDir, userId: 'user-1' });

  resetServices();
  setServices(
    createServiceProviderFake({
      projects: {
        listProjects: async () => [project],
        getProject: async (id: string) => (id === 'p1' ? project : undefined),
      },
    }),
  );

  app = new Hono<HonoEnv>();
  app.use('*', async (c, next) => {
    c.set('userId', 'user-1');
    await next();
  });
  app.route('/browse', browseRoutes);
  app.route('/files', filesRoutes);
  app.route('/projects', designProjectRoutes);
  app.route('/projects', projectGitRoutes);
  app.route('/tests', testRoutes);
});

afterAll(() => {
  resetServices();
  rmSync(projectDir, { recursive: true, force: true });
});

const post = (path: string, body: string) =>
  app.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });

/** Per route: a body with a field of the wrong type, and the message for `{}`. */
const ROUTES: [path: string, wrongType: object, missing: string][] = [
  ['/browse/git-init', { path: 5 }, 'path is required'],
  ['/browse/create-directory', { parent: '/x', name: 5 }, 'parent is required'],
  ['/browse/open-directory', { path: 5 }, 'path or threadId is required'],
  ['/browse/open-in-editor', { path: 5, editor: 'vim' }, 'path is required'],
  ['/browse/symbols/index', { path: 5 }, 'path is required'],
  ['/files/write', { path: ['a'], content: 'x' }, 'path is required'],
  ['/projects/p1/designs/directory', { designId: 5 }, 'Design id is required'],
  ['/projects/p1/checkout', { branch: { a: 1 } }, 'Missing required field: branch'],
  ['/tests/p1/run', { file: 5 }, 'Missing file parameter'],
];

describe('malformed request bodies', () => {
  test.each(ROUTES)('POST %s answers 400', async (path, wrongType, missing) => {
    for (const body of [JSON.stringify(wrongType), 'null', '[]', '{not json']) {
      const res = await post(path, body);
      expect([body, res.status]).toEqual([body, 400]);
    }
    const res = await post(path, '{}');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: missing });
  });

  test('a project the caller cannot reach answers 404 before the body is read', async () => {
    for (const path of ['/projects/p2/designs/directory', '/projects/p2/checkout', '/tests/p2/run'])
      expect((await post(path, '{not json')).status).toBe(404);
  });

  test('POST /files/write refuses a content that is not text, and accepts an empty one', async () => {
    const path = join(projectDir, 'src', 'a.txt');
    writeFileSync(path, 'before');

    const refused = await post('/files/write', JSON.stringify({ path, content: { a: 1 } }));
    expect(refused.status).toBe(400);
    expect(readFileSync(path, 'utf-8')).toBe('before');

    const missing = await post('/files/write', JSON.stringify({ path }));
    expect(await missing.json()).toEqual({ error: 'content is required' });

    expect((await post('/files/write', JSON.stringify({ path, content: '' }))).status).toBe(200);
    expect(readFileSync(path, 'utf-8')).toBe('');
  });
});

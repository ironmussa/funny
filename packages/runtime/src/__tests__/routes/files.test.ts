/**
 * Regression tests for files.ts symlink-escape protection (audit C2).
 *
 * The route resolves every user-supplied path through `realpath()` once, then
 * performs all I/O on the canonical path. A symlink swap between check and
 * use cannot escape the project scope.
 */

import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { execFileSync } from 'child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { getNativeGit } from '@funny/core/git';
import { signMediaClaim } from '@funny/shared/auth/media-url-signature';
import { deriveRunnerForwardingKey, deriveRunnerMediaKey } from '@funny/shared/auth/runner-keys';
import { canCreateSymlinks } from '@funny/test-kit';
import { Hono } from 'hono';

import { clearRunnerKeys, configureRunnerKeys } from '../../lib/runner-keys.js';
import filesRoutes, { rawFileHeaders } from '../../routes/files.js';
import { setServices, resetServices } from '../../services/service-registry.js';
import type { HonoEnv } from '../../types/hono-env.js';
import { buildProject, createServiceProviderFake } from '../helpers/builders.js';

describe('files routes — symlink escape protection', () => {
  let projectDir: string;
  let outsideDir: string;
  let secretFile: string;
  let app: Hono<HonoEnv>;
  let fakeServices: ReturnType<typeof createServiceProviderFake>;

  beforeAll(() => {
    const tmp = mkdtempSync(join(tmpdir(), 'funny-files-test-'));
    projectDir = join(tmp, 'project');
    outsideDir = join(tmp, 'outside');
    mkdirSync(projectDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    secretFile = join(outsideDir, 'secret.txt');
    writeFileSync(secretFile, 'TOP SECRET', 'utf-8');

    // A symlink inside the project that points OUTSIDE the project.
    if (canCreateSymlinks()) symlinkSync(secretFile, join(projectDir, 'escape.txt'));

    fakeServices = createServiceProviderFake({
      projects: {
        listProjects: async (_userId: string) => [
          buildProject({ id: 'p1', name: 'p', path: projectDir }),
        ],
      },
    });

    resetServices();
    setServices(fakeServices);

    app = new Hono<HonoEnv>();
    app.use('*', async (c, next) => {
      c.set('userId', 'user-1');
      await next();
    });
    app.route('/', filesRoutes);
  });

  afterAll(() => {
    resetServices();
    clearRunnerKeys();
    try {
      rmSync(join(projectDir, '..'), { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  });

  // Windows refuses symlinks without Developer Mode.
  test.skipIf(!canCreateSymlinks())(
    'GET /read denies a symlink that escapes the project scope',
    async () => {
      const escape = join(projectDir, 'escape.txt');
      const res = await app.request(`/read?path=${encodeURIComponent(escape)}`);
      expect(res.status).toBe(403);
    },
  );

  // Regression: a project added through a link (`~/link/repo`) refused every one
  // of its own files, whose real path starts elsewhere.
  test.skipIf(!canCreateSymlinks())(
    'a project reached through a link opens its own files, and still nothing outside',
    async () => {
      const link = join(projectDir, '..', 'link');
      symlinkSync(join(projectDir, '..'), link);
      const linked = join(link, 'project');
      writeFileSync(join(projectDir, 'report.md'), 'hello');
      resetServices();
      setServices(
        createServiceProviderFake({
          projects: { listProjects: async () => [buildProject({ id: 'p1', path: linked })] },
        }),
      );
      try {
        const read = (path: string) => app.request(`/read?path=${encodeURIComponent(path)}`);
        const own = await read(join(linked, 'report.md'));
        expect(own.status).toBe(200);
        expect(await own.json()).toEqual({ content: 'hello' });
        expect((await read(join(linked, 'escape.txt'))).status).toBe(403);
        expect((await read(join(link, 'outside', 'secret.txt'))).status).toBe(403);
      } finally {
        resetServices();
        setServices(fakeServices);
      }
    },
  );

  // Windows refuses symlinks without Developer Mode.
  test.skipIf(!canCreateSymlinks())(
    'POST /write denies a symlink that escapes the project scope',
    async () => {
      const escape = join(projectDir, 'escape.txt');
      const res = await app.request('/write', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: escape, content: 'pwned' }),
      });
      expect(res.status).toBe(403);
    },
  );

  // Windows refuses symlinks without Developer Mode.
  test.skipIf(!canCreateSymlinks())(
    'POST /write does not create the target of a dangling link, and still follows one inside',
    async () => {
      const write = (path: string) =>
        app.request('/write', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path, content: 'written' }),
        });
      symlinkSync(join(outsideDir, 'created.txt'), join(projectDir, 'dangling.txt'));
      expect((await write(join(projectDir, 'dangling.txt'))).status).toBe(404);
      expect(existsSync(join(outsideDir, 'created.txt'))).toBe(false);

      writeFileSync(join(projectDir, 'real.txt'), 'before');
      symlinkSync(join(projectDir, 'real.txt'), join(projectDir, 'alias.txt'));
      expect((await write(join(projectDir, 'alias.txt'))).status).toBe(200);
      expect(readFileSync(join(projectDir, 'real.txt'), 'utf8')).toBe('written');
    },
  );

  // Windows refuses symlinks without Developer Mode.
  test.skipIf(!canCreateSymlinks())(
    'GET /raw denies a symlink that escapes the project scope',
    async () => {
      const escape = join(projectDir, 'escape.txt');
      const res = await app.request(`/raw?path=${encodeURIComponent(escape)}`);
      expect(res.status).toBe(403);
    },
  );

  test('GET /read allows a real file inside the project', async () => {
    const inside = join(projectDir, 'inside.txt');
    writeFileSync(inside, 'hello', 'utf-8');
    const res = await app.request(`/read?path=${encodeURIComponent(inside)}`);
    expect(res.status).toBe(200);
    const body: { content: string } = await res.json();
    expect(body.content).toBe('hello');
  });
});

describe('files routes — per-user temp assets scope', () => {
  // The agent writes dev assets to `<os-tmpdir>/funny-<userId>/`; those paths
  // are authorized for media serving even though they live outside any project.
  const USER = 'user-1';
  let assetsRoot: string;
  let assetFile: string;
  let app: Hono<HonoEnv>;

  beforeAll(() => {
    // Must match the canonical scope: <realpath(tmpdir)>/funny-<userId>.
    assetsRoot = join(realpathSync(tmpdir()), `funny-${USER}`);
    mkdirSync(assetsRoot, { recursive: true });
    assetFile = join(assetsRoot, 'render.png');
    writeFileSync(assetFile, 'PNGBYTES', 'utf-8');

    const fakeServices = createServiceProviderFake({
      projects: {
        // No projects — proves the assets scope is independent of any project.
        listProjects: async (_userId: string) => [],
      },
    });
    resetServices();
    setServices(fakeServices);

    app = new Hono<HonoEnv>();
    app.use('*', async (c, next) => {
      c.set('userId', USER);
      await next();
    });
    app.route('/', filesRoutes);
  });

  afterAll(() => {
    resetServices();
    try {
      rmSync(assetsRoot, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  });

  test('GET /raw allows a file inside the per-user assets root', async () => {
    // Bun.file is undefined under vitest's Node env, so the stream stage 500s —
    // assert the security wiring instead: an in-scope assets path is NOT denied
    // (403) at the scope check. Under Bun at runtime this is a 200 stream.
    const res = await app.request(`/raw?path=${encodeURIComponent(assetFile)}`);
    expect(res.status).not.toBe(403);
  });

  test("GET /raw denies another user's assets root", async () => {
    const otherFile = join(realpathSync(tmpdir()), 'funny-user-2', 'render.png');
    const res = await app.request(`/raw?path=${encodeURIComponent(otherFile)}`);
    expect(res.status).toBe(403);
  });

  test('GET /raw denies a sibling-prefix escape of the assets root', async () => {
    // `funny-user-1evil` must not match `funny-user-1` (the `+ sep` guard).
    const sibling = join(realpathSync(tmpdir()), `funny-${USER}evil`, 'x.png');
    const res = await app.request(`/raw?path=${encodeURIComponent(sibling)}`);
    expect(res.status).toBe(403);
  });
});

// Blame is native-only (no CLI fallback, see core/git/blame.ts). A checkout
// without the built @funny/native-git addon, such as a fresh worktree, gets
// a 500 by design; CI builds the addon before the runtime suite.
const nativeGitAvailable = getNativeGit() !== null;

describe('files routes — git blame', () => {
  let repoDir: string;
  let outsideDir: string;
  let app: Hono<HonoEnv>;

  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, {
      cwd,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Blame Tester',
        GIT_AUTHOR_EMAIL: 'blame@test.dev',
        GIT_COMMITTER_NAME: 'Blame Tester',
        GIT_COMMITTER_EMAIL: 'blame@test.dev',
      },
      stdio: 'pipe',
    });
  const gitAs = (cwd: string, author: { name: string; email: string }, ...args: string[]) =>
    execFileSync('git', args, {
      cwd,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: author.name,
        GIT_AUTHOR_EMAIL: author.email,
        GIT_COMMITTER_NAME: author.name,
        GIT_COMMITTER_EMAIL: author.email,
      },
      stdio: 'pipe',
    });

  beforeAll(() => {
    const tmp = mkdtempSync(join(tmpdir(), 'funny-blame-test-'));
    repoDir = join(tmp, 'repo');
    outsideDir = join(tmp, 'outside');
    mkdirSync(repoDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    git(repoDir, 'init', '-b', 'main');
    writeFileSync(
      join(repoDir, 'tracked.ts'),
      'const a = 1;\nconst b = 2;\nconst c = 3;\n',
      'utf-8',
    );
    git(repoDir, 'add', 'tracked.ts');
    git(repoDir, 'commit', '-m', 'add tracked.ts');

    writeFileSync(join(repoDir, 'origin.ts'), 'export const moved = true;\n', 'utf-8');
    gitAs(repoDir, { name: 'Jhonner Creator', email: 'jhonner@test.dev' }, 'add', 'origin.ts');
    gitAs(
      repoDir,
      { name: 'Jhonner Creator', email: 'jhonner@test.dev' },
      'commit',
      '-m',
      'create origin.ts',
    );
    mkdirSync(join(repoDir, 'src'), { recursive: true });
    gitAs(
      repoDir,
      { name: 'Jesus Mover', email: 'jesus@test.dev' },
      'mv',
      'origin.ts',
      'src/moved.ts',
    );
    gitAs(
      repoDir,
      { name: 'Jesus Mover', email: 'jesus@test.dev' },
      'commit',
      '-m',
      'move origin.ts',
    );

    writeFileSync(join(outsideDir, 'secret.txt'), 'TOP SECRET', 'utf-8');
    if (canCreateSymlinks()) {
      symlinkSync(join(outsideDir, 'secret.txt'), join(repoDir, 'escape.txt'));
    }

    const fakeServices = createServiceProviderFake({
      projects: {
        listProjects: async (_userId: string) => [
          buildProject({ id: 'p1', name: 'repo', path: repoDir }),
        ],
      },
    });

    resetServices();
    setServices(fakeServices);

    app = new Hono<HonoEnv>();
    app.use('*', async (c, next) => {
      c.set('userId', 'user-1');
      await next();
    });
    app.route('/', filesRoutes);
  });

  afterAll(() => {
    resetServices();
    try {
      rmSync(join(repoDir, '..'), { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  });

  test.skipIf(!nativeGitAvailable)(
    'GET /blame attributes every committed line to the commit that added it',
    async () => {
      const tracked = join(repoDir, 'tracked.ts');
      const res = await app.request(`/blame?path=${encodeURIComponent(tracked)}`);
      expect(res.status).toBe(200);
      const body: {
        hunks: Array<{ startLine: number; lineCount: number; author: string; commitHash: string }>;
        blamedLineCount: number;
      } = await res.json();
      expect(body.blamedLineCount).toBe(3);
      expect(body.hunks.length).toBeGreaterThanOrEqual(1);
      // The whole file came from one commit, so the hunks cover lines 1..3.
      const coveredLines = body.hunks.reduce((n, h) => n + h.lineCount, 0);
      expect(coveredLines).toBe(3);
      expect(body.hunks[0].author).toBe('Blame Tester');
      expect(body.hunks[0].commitHash).toMatch(/^[0-9a-f]{40}$/);
    },
  );

  // Windows refuses symlinks without Developer Mode.
  test.skipIf(!canCreateSymlinks())(
    'GET /blame denies a symlink that escapes the project scope',
    async () => {
      const escape = join(repoDir, 'escape.txt');
      const res = await app.request(`/blame?path=${encodeURIComponent(escape)}`);
      expect(res.status).toBe(403);
    },
  );

  test('GET /history follows file moves back to the creation commit', async () => {
    const moved = join(repoDir, 'src', 'moved.ts');
    const res = await app.request(`/history?path=${encodeURIComponent(moved)}`);
    expect(res.status).toBe(200);
    const body: Array<{
      author: string;
      message: string;
      status: string;
      path: string;
      previousPath: string | null;
    }> = await res.json();
    expect(body.map((entry) => entry.author)).toEqual(['Jesus Mover', 'Jhonner Creator']);
    expect(body[0]).toMatchObject({
      message: 'move origin.ts',
      status: 'renamed',
      path: 'src/moved.ts',
      previousPath: 'origin.ts',
    });
    expect(body[1]).toMatchObject({
      message: 'create origin.ts',
      status: 'added',
      path: 'origin.ts',
      previousPath: null,
    });
  });
});

describe('files routes — /raw-signed (transport C)', () => {
  const SECRET = 'runtime-test-secret';
  // Security H1: media URLs are signed with THIS runner's derived media key.
  const MEDIA_KEY = deriveRunnerMediaKey(deriveRunnerForwardingKey(SECRET, 'runner-files'));
  const USER = 'user-1';
  let projectDir: string;
  let outsideDir: string;
  let insideFile: string;
  let outsideFile: string;
  let app: Hono<HonoEnv>;

  function signedUrl(opts: {
    urlPath: string;
    signPath?: string;
    expires?: number;
    secret?: string;
  }): string {
    const expires = opts.expires ?? Date.now() + 60_000;
    const sig = signMediaClaim(
      { path: opts.signPath ?? opts.urlPath, userId: USER, expires },
      opts.secret ?? MEDIA_KEY,
    );
    const p = new URLSearchParams({ path: opts.urlPath, u: USER, exp: String(expires), sig });
    return `/raw-signed?${p.toString()}`;
  }

  beforeAll(() => {
    configureRunnerKeys({ runnerId: 'runner-files', rootSecret: SECRET });
    const tmp = mkdtempSync(join(tmpdir(), 'funny-rawsigned-test-'));
    projectDir = join(tmp, 'project');
    outsideDir = join(tmp, 'outside');
    mkdirSync(projectDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    insideFile = join(projectDir, 'pic.png');
    outsideFile = join(outsideDir, 'secret.png');
    writeFileSync(insideFile, 'PNGBYTES', 'utf-8');
    writeFileSync(outsideFile, 'SECRET', 'utf-8');

    const fakeServices = createServiceProviderFake({
      projects: {
        listProjects: async (_userId: string) => [
          buildProject({ id: 'p1', name: 'p', path: projectDir }),
        ],
      },
    });
    resetServices();
    setServices(fakeServices);

    // NO auth middleware here — /raw-signed authenticates via the signature alone.
    app = new Hono<HonoEnv>();
    app.route('/', filesRoutes);
  });

  afterAll(() => {
    resetServices();
    try {
      rmSync(join(projectDir, '..'), { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  });

  test('a valid in-scope signature passes auth + scope (reaches the stream stage)', async () => {
    // NOTE: the actual byte streaming uses `Bun.file`, which is undefined under
    // vitest's Node env (the same reason /raw's happy path isn't asserted here) —
    // so this 500s on the stream itself. What we assert is the security wiring:
    // a valid signature for an in-scope path is NOT rejected at auth (401) or
    // scope (403); it gets all the way to streaming. Under Bun at runtime it's 200.
    const res = await app.request(signedUrl({ urlPath: insideFile }));
    expect(res.status).not.toBe(401);
    expect(res.status).not.toBe(403);
  });

  test('401 for an expired signature', async () => {
    const res = await app.request(signedUrl({ urlPath: insideFile, expires: Date.now() - 1 }));
    expect(res.status).toBe(401);
  });

  test('401 when the path is tampered (signature no longer matches)', async () => {
    // Sign the in-scope file but request a different path under the same params.
    const res = await app.request(signedUrl({ urlPath: outsideFile, signPath: insideFile }));
    expect(res.status).toBe(401);
  });

  test('401 for a signature minted with the wrong secret', async () => {
    const res = await app.request(signedUrl({ urlPath: insideFile, secret: 'wrong-secret' }));
    expect(res.status).toBe(401);
  });

  test('401 for a URL signed with the root secret instead of the runner key (H1)', async () => {
    const res = await app.request(signedUrl({ urlPath: insideFile, secret: SECRET }));
    expect(res.status).toBe(401);
  });

  test("401 for a URL signed with ANOTHER runner's media key (H1)", async () => {
    const other = deriveRunnerMediaKey(deriveRunnerForwardingKey(SECRET, 'runner-other'));
    const res = await app.request(signedUrl({ urlPath: insideFile, secret: other }));
    expect(res.status).toBe(401);
  });

  test('403 for a validly-signed path that is OUTSIDE the user project scope', async () => {
    // The signature is authentication, not authorization: a valid token for an
    // out-of-scope path is still denied by the per-user scope check.
    const res = await app.request(signedUrl({ urlPath: outsideFile }));
    expect(res.status).toBe(403);
  });
});

describe('files routes — rawFileHeaders (inline active content)', () => {
  test('an SVG stays an image but is sandboxed and never sniffed', () => {
    const headers = rawFileHeaders('/p/logo.svg');
    expect(headers['Content-Type']).toBe('image/svg+xml');
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Content-Security-Policy']).toMatch(/^sandbox\b/);
  });

  test('passive media is nosniff without a sandbox (PDF viewer keeps working)', () => {
    for (const path of ['/p/a.png', '/p/a.pdf', '/p/a.mp4', '/p/unknown.html']) {
      const headers = rawFileHeaders(path);
      expect(headers['X-Content-Type-Options']).toBe('nosniff');
      expect(headers['Content-Security-Policy']).toBeUndefined();
    }
    expect(rawFileHeaders('/p/unknown.html')['Content-Type']).toBe('application/octet-stream');
  });

  test('an extension named like an inherited object member is an unknown type', () => {
    for (const path of ['/p/a.constructor', '/p/a.__proto__']) {
      expect(rawFileHeaders(path)['Content-Type']).toBe('application/octet-stream');
    }
  });
});

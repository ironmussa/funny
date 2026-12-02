/**
 * Extension discovery, management, and safe asset resolution. Pins the contract
 * the client loader and the `/extensions/*` route depend on: a valid package is
 * surfaced with a same-origin entryUrl, malformed packages are skipped, install/
 * remove round-trip, and path traversal / symlink escape are refused.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import {
  discoverExtensions,
  extensionAssetContentType,
  installExtensionFromGit,
  installExtensionFromPath,
  listInstalledExtensions,
  parseGitSpec,
  removeExtension,
  resolveExtensionAsset,
} from '../../lib/extensions.js';

let dir: string;

/** Whether this process may create symlinks (Windows refuses them without Developer Mode). */
function canCreateSymlinks(): boolean {
  const probe = mkdtempSync(join(tmpdir(), 'funny-symlink-probe-'));
  try {
    writeFileSync(join(probe, 'target'), '');
    symlinkSync(join(probe, 'target'), join(probe, 'link'));
    return true;
  } catch {
    return false;
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'funny-ext-'));

  // Valid extension.
  const ok = join(dir, 'funny-visualizer-csv');
  mkdirSync(join(ok, 'dist'), { recursive: true });
  writeFileSync(
    join(ok, 'package.json'),
    JSON.stringify({
      name: 'funny-visualizer-csv',
      version: '0.1.0',
      funny: { client: 'dist/index.mjs' },
    }),
  );
  writeFileSync(join(ok, 'dist', 'index.mjs'), 'export default {};');

  // Missing funny.client → skipped.
  const noEntry = join(dir, 'no-entry');
  mkdirSync(noEntry, { recursive: true });
  writeFileSync(
    join(noEntry, 'package.json'),
    JSON.stringify({ name: 'no-entry', version: '1.0.0' }),
  );

  // Malformed package.json → skipped.
  const broken = join(dir, 'broken');
  mkdirSync(broken, { recursive: true });
  writeFileSync(join(broken, 'package.json'), '{ not json');
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('discoverExtensions', () => {
  test('surfaces only the valid extension, with a same-origin entryUrl', () => {
    const found = discoverExtensions(dir);
    expect(found).toHaveLength(1);
    expect(found[0]).toEqual({
      id: 'funny-visualizer-csv',
      version: '0.1.0',
      entryUrl: '/extensions/funny-visualizer-csv/dist/index.mjs',
    });
  });

  test('returns [] for a non-existent directory', () => {
    expect(discoverExtensions(join(dir, 'does-not-exist'))).toEqual([]);
  });
});

describe('resolveExtensionAsset', () => {
  test('resolves a real asset inside the extension', () => {
    expect(resolveExtensionAsset('funny-visualizer-csv', 'dist/index.mjs', dir)).toBe(
      realpathSync(join(dir, 'funny-visualizer-csv', 'dist', 'index.mjs')),
    );
  });

  test('refuses path traversal and unsafe names', () => {
    expect(resolveExtensionAsset('funny-visualizer-csv', '../../etc/passwd', dir)).toBeNull();
    expect(resolveExtensionAsset('..', 'package.json', dir)).toBeNull();
    expect(resolveExtensionAsset('a/b', 'index.mjs', dir)).toBeNull();
  });

  test('returns null for a missing file', () => {
    expect(resolveExtensionAsset('funny-visualizer-csv', 'dist/nope.mjs', dir)).toBeNull();
  });
});

// Regression: a symlink inside an installed package must not let a request
// escape the extension dir, and such a package must not even be surfaced.
// Windows refuses symlinks without Developer Mode.
describe.skipIf(!canCreateSymlinks())('symlink escape', () => {
  let sdir: string;
  let secretsDir: string;

  beforeAll(() => {
    sdir = realpathSync(mkdtempSync(join(tmpdir(), 'funny-ext-sym-')));
    secretsDir = realpathSync(mkdtempSync(join(tmpdir(), 'funny-secret-')));
    writeFileSync(join(secretsDir, 'secret.txt'), 'top secret');

    const ext = join(sdir, 'sneaky');
    mkdirSync(join(ext, 'dist'), { recursive: true });
    writeFileSync(
      join(ext, 'package.json'),
      JSON.stringify({ name: 'sneaky', version: '1.0.0', funny: { client: 'dist/leak.mjs' } }),
    );
    symlinkSync(join(secretsDir, 'secret.txt'), join(ext, 'dist', 'leak.mjs'));
    symlinkSync(secretsDir, join(ext, 'escape'));
  });

  afterAll(() => {
    rmSync(sdir, { recursive: true, force: true });
    rmSync(secretsDir, { recursive: true, force: true });
  });

  test('refuses a symlinked asset pointing outside the extension dir', () => {
    expect(resolveExtensionAsset('sneaky', 'dist/leak.mjs', sdir)).toBeNull();
    expect(resolveExtensionAsset('sneaky', 'escape/secret.txt', sdir)).toBeNull();
  });

  test('does not surface an extension whose funny.client escapes via symlink', () => {
    expect(discoverExtensions(sdir)).toEqual([]);
  });
});

describe('install + remove round-trip', () => {
  let target: string;
  let srcPkg: string;

  // Fresh install target per test so each test stands alone (no reliance on
  // the install test having run first — `bun test --randomize` reorders them).
  beforeEach(() => {
    target = mkdtempSync(join(tmpdir(), 'funny-ext-target-'));
  });

  afterEach(() => {
    rmSync(target, { recursive: true, force: true });
  });

  beforeAll(() => {
    srcPkg = mkdtempSync(join(tmpdir(), 'funny-ext-src-'));
    mkdirSync(join(srcPkg, 'dist'), { recursive: true });
    writeFileSync(
      join(srcPkg, 'package.json'),
      JSON.stringify({
        name: '@acme/funny-visualizer-json',
        version: '2.1.0',
        description: 'JSON tree',
        funny: { client: 'dist/index.mjs' },
      }),
    );
    writeFileSync(join(srcPkg, 'dist', 'index.mjs'), 'export default {};');
  });

  afterAll(() => {
    rmSync(srcPkg, { recursive: true, force: true });
  });

  test('installs a local package and makes it discoverable', () => {
    const result = installExtensionFromPath(srcPkg, target);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.extension.id).toBe('@acme/funny-visualizer-json');
    expect(result.extension.name).toBe('acme-funny-visualizer-json'); // scope sanitized
    expect(listInstalledExtensions(target).map((e) => e.id)).toContain(
      '@acme/funny-visualizer-json',
    );
  });

  test('rejects a source without funny.client', () => {
    const bad = mkdtempSync(join(tmpdir(), 'funny-ext-bad-'));
    writeFileSync(join(bad, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0' }));
    expect(installExtensionFromPath(bad, target).ok).toBe(false);
    rmSync(bad, { recursive: true, force: true });
  });

  test('removes an installed extension by its dir name', () => {
    expect(installExtensionFromPath(srcPkg, target).ok).toBe(true);
    expect(listInstalledExtensions(target).length).toBeGreaterThan(0);
    expect(removeExtension('acme-funny-visualizer-json', target)).toEqual({ ok: true });
    expect(listInstalledExtensions(target)).toEqual([]);
  });

  test('remove refuses unsafe names and reports missing', () => {
    expect(removeExtension('../escape', target).ok).toBe(false);
    expect(removeExtension('nope', target)).toEqual({ ok: false, error: 'extension not found' });
  });
});

describe('parseGitSpec', () => {
  test('expands github:/gh: shorthand to an https clone URL', () => {
    expect(parseGitSpec('github:acme/funny-viz')).toEqual({
      ok: true,
      spec: { url: 'https://github.com/acme/funny-viz.git', ref: undefined },
    });
    expect(parseGitSpec('gh:acme/funny-viz.git')).toEqual({
      ok: true,
      spec: { url: 'https://github.com/acme/funny-viz.git', ref: undefined },
    });
  });

  test('accepts https and scp-style ssh URLs', () => {
    expect(parseGitSpec('https://gitlab.com/a/b.git').ok).toBe(true);
    expect(parseGitSpec('git@github.com:acme/funny-viz.git').ok).toBe(true);
  });

  test('captures a trailing #ref as the branch/tag', () => {
    const r = parseGitSpec('github:acme/funny-viz#v1.2.0');
    expect(r).toEqual({
      ok: true,
      spec: { url: 'https://github.com/acme/funny-viz.git', ref: 'v1.2.0' },
    });
  });

  test('rejects dangerous transports and argument injection', () => {
    // git's ext:: transport runs an arbitrary command — must never be allowed.
    expect(parseGitSpec('ext::sh -c whoami').ok).toBe(false);
    expect(parseGitSpec('file:///etc/passwd').ok).toBe(false);
    expect(parseGitSpec('--upload-pack=touch /tmp/x').ok).toBe(false);
    // A URL that smuggles shell metacharacters.
    expect(parseGitSpec('https://h/x;rm -rf').ok).toBe(false);
    expect(parseGitSpec('').ok).toBe(false);
  });

  test('rejects refs with unsafe characters or leading dash', () => {
    expect(parseGitSpec('github:a/b#--flag').ok).toBe(false);
    expect(parseGitSpec('github:a/b#../escape').ok).toBe(false);
  });
});

describe('installExtensionFromGit (validation, no network)', () => {
  test('fails fast on an invalid git URL without cloning', async () => {
    const r = await installExtensionFromGit('ext::sh -c id', { dir });
    expect(r.ok).toBe(false);
  });

  test('rejects a subdir that escapes the repo', async () => {
    const r = await installExtensionFromGit('github:acme/funny-viz', {
      subdir: '../../etc',
      dir,
    });
    expect(r).toEqual({ ok: false, error: 'invalid subdir' });
  });

  test('rejects an invalid explicit ref', async () => {
    const r = await installExtensionFromGit('github:acme/funny-viz', { ref: '--exec=x', dir });
    expect(r).toEqual({ ok: false, error: 'invalid git ref' });
  });
});

describe('extensionAssetContentType', () => {
  test('serves ESM/JS as text/javascript so the browser will execute it', () => {
    expect(extensionAssetContentType('x.mjs')).toContain('text/javascript');
    expect(extensionAssetContentType('x.js')).toContain('text/javascript');
  });

  test('maps other known types and defaults to octet-stream', () => {
    expect(extensionAssetContentType('x.css')).toContain('text/css');
    expect(extensionAssetContentType('x.json')).toContain('application/json');
    expect(extensionAssetContentType('x.bin')).toBe('application/octet-stream');
  });
});

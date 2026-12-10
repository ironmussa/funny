import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';

import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';

import { mountBunAssets } from '../../hosts/bun/assets.js';
import type { ServerEnv } from '../../lib/types.js';

const JS = 'export const x = 1;'.repeat(200);

describe('mountBunAssets', () => {
  let dir: string;
  let app: Hono<ServerEnv>;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'funny-assets-'));
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>funny</title>');
    writeFileSync(join(dir, 'assets', 'App-abc123.js'), JS);
    writeFileSync(join(dir, 'assets', 'App-abc123.js.br'), brotliCompressSync(JS));
    writeFileSync(join(dir, 'assets', 'App-abc123.js.gz'), gzipSync(JS));
    app = new Hono<ServerEnv>();
    app.use('*', secureHeaders());
    mountBunAssets(app, dir);
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test('hashed assets are cached for a year, as immutable', async () => {
    const res = await app.request('/assets/App-abc123.js');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Content-Type')).toContain('javascript');
  });

  test('serves the brotli copy when the browser accepts it', async () => {
    const res = await app.request('/assets/App-abc123.js', {
      headers: { 'Accept-Encoding': 'gzip, deflate, br' },
    });
    expect(res.headers.get('Content-Encoding')).toBe('br');
    expect(res.headers.get('Vary')).toContain('Accept-Encoding');
    expect(res.headers.get('Content-Type')).toContain('javascript');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
  });

  test('falls back to gzip, then to the plain file', async () => {
    const gz = await app.request('/assets/App-abc123.js', {
      headers: { 'Accept-Encoding': 'gzip' },
    });
    expect(gz.headers.get('Content-Encoding')).toBe('gzip');
    const plain = await app.request('/assets/App-abc123.js');
    expect(plain.headers.get('Content-Encoding')).toBeNull();
    expect(await plain.text()).toBe(JS);
  });

  test('index.html and the SPA fallback revalidate', async () => {
    const root = await app.request('/');
    expect(root.status).toBe(200);
    expect(root.headers.get('Cache-Control')).toBe('no-cache');
    const deep = await app.request('/projects/p1/threads/t1');
    expect(deep.status).toBe(200);
    expect(deep.headers.get('Cache-Control')).toBe('no-cache');
    expect(deep.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });
});

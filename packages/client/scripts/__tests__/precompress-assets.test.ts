import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';

import { buildOutDir, precompressDir } from '../precompress-assets';

let dir: string;
const JS = 'export const value = "funny";\n'.repeat(200);

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'funny-precompress-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'assets', 'App-abc.js'), JS);
  writeFileSync(join(dir, 'assets', 'tiny.js'), 'export {};');
  writeFileSync(join(dir, 'assets', 'font.woff2'), Buffer.alloc(4096, 1));
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

test('writes brotli and gzip copies of text assets, and skips tiny and binary ones', async () => {
  await precompressDir(dir);
  const file = join(dir, 'assets', 'App-abc.js');
  expect(brotliDecompressSync(readFileSync(`${file}.br`)).toString()).toBe(JS);
  expect(gunzipSync(readFileSync(`${file}.gz`)).toString()).toBe(JS);
  expect(existsSync(join(dir, 'assets', 'tiny.js.br'))).toBe(false);
  expect(existsSync(join(dir, 'assets', 'font.woff2.br'))).toBe(false);
});

test('an absolute outDir is used as is, a relative one from the root', () => {
  const root = join(tmpdir(), 'client');
  const absolute = join(tmpdir(), 'elsewhere', 'dist');
  expect(buildOutDir(root, absolute)).toBe(absolute);
  expect(buildOutDir(root, 'dist')).toBe(join(root, 'dist'));
});

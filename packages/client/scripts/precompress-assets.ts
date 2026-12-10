import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';

import type { Plugin } from 'vite';

const brotli = promisify(brotliCompress);
const gz = promisify(gzip);

/** Text and WASM files worth compressing. Fonts (woff/woff2) are already compressed. */
const COMPRESSIBLE = /\.(?:js|mjs|css|html|json|svg|wasm|webmanifest|ttf)$/;
/** Below this size the header overhead eats the gain. */
const MIN_BYTES = 1024;

/**
 * Writes `<file>.br` and `<file>.gz` next to every compressible file of `dir`
 * (recursively), when the compressed copy is smaller. The server serves them
 * with `serveStatic({ precompressed: true })` (`server/src/hosts/bun/assets.ts`).
 * Brotli quality 9: close to 11 in size, and fast enough for ~25 MB of chunks.
 */
export async function precompressDir(dir: string): Promise<number> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  const files = entries
    .filter((e) => e.isFile() && COMPRESSIBLE.test(e.name))
    .map((e) => join(e.parentPath, e.name));
  let written = 0;
  await Promise.all(
    files.map(async (file) => {
      const raw = await readFile(file);
      if (raw.byteLength < MIN_BYTES) return;
      const [br, gzipped] = await Promise.all([
        brotli(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }),
        gz(raw, { level: 9 }),
      ]);
      if (br.byteLength < raw.byteLength) {
        await writeFile(`${file}.br`, br);
        written++;
      }
      if (gzipped.byteLength < raw.byteLength) {
        await writeFile(`${file}.gz`, gzipped);
        written++;
      }
    }),
  );
  return written;
}

/** The build's output directory: `outDir` may be relative to the root or absolute. */
export function buildOutDir(root: string, outDir: string): string {
  return resolve(root, outDir);
}

/** Vite plugin: precompress the build output once it is written. */
export function precompressAssets(): Plugin {
  let outDir = 'dist';
  return {
    name: 'funny-precompress-assets',
    apply: 'build',
    configResolved(config) {
      outDir = buildOutDir(config.root, config.build.outDir);
    },
    async closeBundle() {
      await precompressDir(outDir);
    },
  };
}

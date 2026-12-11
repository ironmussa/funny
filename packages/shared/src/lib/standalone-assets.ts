/**
 * Files a standalone `funny` executable (`bun build --compile`, built by
 * `scripts/build-standalone.ts`) cannot embed: the client bundle, the gRPC proto
 * descriptors, the built-in factory flows and the runner's helper scripts.
 *
 * Inside a compiled executable `import.meta.dir` is Bun's virtual filesystem
 * (`/$bunfs/root`, `B:\~BUN\root`), so the paths the packages derive from it
 * point nowhere. The executable's entry (`scripts/standalone/entry.ts`) sets
 * `FUNNY_STANDALONE_ASSETS_DIR` to the folder beside the executable that holds those
 * files; every other build leaves it unset and keeps its own paths.
 */

import { join } from 'node:path';

export const STANDALONE_ASSETS_ENV = 'FUNNY_STANDALONE_ASSETS_DIR';

/** The assets folder of a standalone executable, or `null` in any other build. */
export function standaloneAssetsDir(): string | null {
  const dir = process.env[STANDALONE_ASSETS_ENV];
  return dir ? dir : null;
}

/** `<assets>/<...parts>` in a standalone executable, else `fallback`. */
export function standaloneAssetPath(fallback: string, ...parts: string[]): string {
  const dir = standaloneAssetsDir();
  return dir ? join(dir, ...parts) : fallback;
}

/**
 * Files a standalone `funny` executable (`bun build --compile`, built by
 * `scripts/build-standalone.ts`) cannot embed: the client bundle, the gRPC proto
 * descriptors, the built-in factory flows and the runner's helper scripts.
 *
 * Inside a compiled executable `import.meta.dir` is Bun's virtual filesystem
 * (`/$bunfs/root`, `B:\~BUN\root`), so the paths the packages derive from it
 * point nowhere. The executable's entry (`scripts/standalone/entry.ts`) calls
 * {@link setStandaloneAssetsDir} with the folder beside the executable that
 * holds those files, in each of its processes; every other build never calls
 * it and keeps its own paths.
 *
 * Held in memory, never in an environment variable: the runner passes its
 * environment to agents, so a variable would reach any other funny an agent
 * shell starts and point it at this installation's files.
 */

import { join } from 'node:path';

let assetsDir: string | null = null;

/** Called once by the standalone executable's entry, before the server or runner loads. */
export function setStandaloneAssetsDir(dir: string | null): void {
  assetsDir = dir;
}

/** The assets folder of a standalone executable, or `null` in any other build. */
export function standaloneAssetsDir(): string | null {
  return assetsDir;
}

/** `<assets>/<...parts>` in a standalone executable, else `fallback`. */
export function standaloneAssetPath(fallback: string, ...parts: string[]): string {
  return assetsDir ? join(assetsDir, ...parts) : fallback;
}

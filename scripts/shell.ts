/**
 * Cross-platform command lines for the repo scripts. A step or test script is a
 * shell string (`a && b`, quoted arguments), so it needs a shell, but Windows has
 * no `sh` on PATH. Bun Shell (`bun exec`) ships with Bun and runs the same syntax
 * on Linux, macOS and Windows.
 */
import { delimiter } from 'node:path';

/** argv that runs `command` through Bun Shell, with the Bun binary running this script. */
export function shellArgv(command: string): string[] {
  return [process.execPath, 'exec', command];
}

/**
 * `env` with `dirs` put first on PATH, joined with the platform's separator
 * (`;` on Windows). Windows names the variable `Path` as often as `PATH`: every
 * spelling is folded into one `PATH` so the child does not get two.
 */
export function withPathPrefix(env: Record<string, string | undefined>, dirs: readonly string[]) {
  const out: Record<string, string> = {};
  let current: string | undefined;
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (key.toUpperCase() === 'PATH') current ??= value;
    else out[key] = value;
  }
  out.PATH = [...dirs, current].filter(Boolean).join(delimiter);
  return out;
}

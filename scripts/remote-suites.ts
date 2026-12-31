// Which suites of a test run go to InstaBox (scripts/remote-test.ts) instead of
// this computer: the heavy ones, whole. A few test files are faster here than a
// machine takes to start.
//
// FUNNY_TEST_REMOTE=off keeps every suite on this computer.

import { join } from 'node:path';

import { instaboxKey } from './lib/instabox-key';
import type { TestRun } from './run-tests';

/** The suites that take this computer's cores for a minute or more, or most of its memory. */
const HEAVY_SUITES = new Set([
  'packages/client',
  'packages/core',
  'packages/runtime',
  'packages/server',
  'packages/shared',
]);

/** The command that runs a suite on another machine, or null when it runs here. */
export type RemoteCommand = (run: TestRun) => string[] | null;

const shellQuote = (arg: string) => `'${arg.replaceAll("'", `'\\''`)}'`;

/** The `RemoteCommand` of this computer; undefined when it has no key of InstaBox. */
export function remoteSuites(
  root: string,
  env: Record<string, string | undefined> = process.env,
): RemoteCommand | undefined {
  if (env.FUNNY_TEST_REMOTE === 'off' || instaboxKey(root, env) === null) return undefined;
  return ({ pkg, testFiles, filter }) => {
    if (testFiles || !HEAVY_SUITES.has(pkg.dir)) return null;
    const suite = `bun run --cwd ${pkg.dir} test${filter ? ` -t ${shellQuote(filter)}` : ''}`;
    return [process.execPath, join(import.meta.dir, 'remote-test.ts'), '--', suite];
  };
}

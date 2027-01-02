/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';

import { killProcessTree } from '@funny/core/agents';
import { buildChildEnv } from '@funny/shared/lib/child-env';

/** A provider CLI as the account code runs it. Tests point `path` at a fixture. */
export interface AccountCli {
  path: string;
  /** Arguments before the subcommand (tests run a script through their runtime). */
  args?: readonly string[];
  /** Set over the runner's own environment (a Claude profile's directory). */
  env?: Record<string, string>;
}

const OUTPUT_LIMIT = 64 * 1024;

export function spawnCli(
  cli: AccountCli,
  args: readonly string[],
  env?: Record<string, string | undefined>,
): ChildProcessWithoutNullStreams {
  const childEnv: NodeJS.ProcessEnv = {
    ...buildChildEnv(cli.env),
    // No browser opens on the runner: the user signs in from their own.
    BROWSER: process.platform === 'win32' ? undefined : 'true',
    NO_BROWSER: '1',
    NO_OPEN_BROWSER: '1',
    ...env,
  };
  return spawn(cli.path, [...(cli.args ?? []), ...args], {
    env: childEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: false,
    windowsHide: true,
    // Its own process group: a CLI can be a wrapper around the real one, and
    // ending it (`killProcessTree`) has to end both.
    detached: process.platform !== 'win32',
  });
}

export interface CliResult {
  /** null when it did not start or was killed. */
  code: number | null;
  stdout: string;
}

/** One short command to its end. Never rejects. */
export function runCli(
  cli: AccountCli,
  args: readonly string[],
  timeoutMs = 15_000,
): Promise<CliResult> {
  return new Promise((resolve) => {
    let stdout = '';
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawnCli(cli, args);
    } catch {
      resolve({ code: null, stdout });
      return;
    }
    const timer = setTimeout(() => killProcessTree(child), timeoutMs);
    child.stdout.on('data', (chunk) => {
      if (stdout.length < OUTPUT_LIMIT) stdout += String(chunk);
    });
    child.stderr.resume();
    child.stdin.on('error', () => {});
    child.stdin.end();
    child.once('error', () => {
      clearTimeout(timer);
      resolve({ code: null, stdout });
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout });
    });
  });
}

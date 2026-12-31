/**
 * How funny spawns the Claude Code child process of `SDKClaudeProcess`. The
 * SDK reads a child's stderr only when it spawns the child itself, so the spawn
 * function here hands that stream to the caller.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import type { Readable } from 'node:stream';

import type { Options } from '@anthropic-ai/claude-agent-sdk';

import { createDebugLogger } from '../debug.js';
import { claudeSpawnEnv } from './sdk-claude-helpers.js';

const dlog = createDebugLogger('sdk');

export type SpawnClaudeCode = NonNullable<Options['spawnClaudeCodeProcess']>;

/**
 * Stops the child and its descendants on abort. On Windows,
 * child.kill('SIGTERM') only kills the immediate process, not the subprocess
 * tree. Use taskkill /F /T to kill the entire tree.
 */
function killWindowsTreeOnAbort(child: ChildProcess, signal: AbortSignal): void {
  const killTree = () => {
    if (child.pid != null) {
      try {
        Bun.spawnSync(['taskkill', '/F', '/T', '/PID', String(child.pid)]);
      } catch {
        // Best-effort: process may have already exited
      }
    }
  };
  if (signal.aborted) {
    killTree();
  } else {
    const onAbort = () => killTree();
    signal.addEventListener('abort', onAbort, { once: true });
    child.once('exit', () => signal.removeEventListener('abort', onAbort));
  }
}

/**
 * The spawn function funny gives the SDK, to:
 * 1. Strip CLAUDECODE from the child env at spawn-time (prevents "nested
 *    session" detection even if the SDK or Bun re-injects it into the env) and
 *    scrub it again (security M8) in case the SDK re-merged process.env; what
 *    funny delivered on purpose (`delivered`) is kept.
 * 2. On Windows, use 'pipe' stdio to avoid inheriting the server socket.
 *
 * `onStderr` receives the child's stderr and must read it.
 */
export function createClaudeSpawn(
  delivered: Record<string, string | undefined> | undefined,
  onStderr: (stderr: Readable) => void,
): SpawnClaudeCode {
  return (options) => {
    const child = spawn(options.command, options.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: options.cwd,
      env: claudeSpawnEnv(options.env, delivered),
      windowsHide: true,
    });
    if (child.stderr) onStderr(child.stderr);
    if (process.platform === 'win32') killWindowsTreeOnAbort(child, options.signal);
    return child;
  };
}

/**
 * Logs a child's stderr and passes its text on as it comes. Resolves once the
 * stream is closed, which can be after the child's `exit`.
 */
export function readClaudeStderr(stderr: Readable, onText: (text: string) => void): Promise<null> {
  stderr.setEncoding('utf8');
  stderr.on('data', (text: string) => {
    // stderr carries notices too: a non-zero exit fails the query, logged there.
    dlog.warn('child stderr', { data: text.trimEnd() });
    onText(text);
  });
  return new Promise((resolve) => stderr.once('close', () => resolve(null)));
}

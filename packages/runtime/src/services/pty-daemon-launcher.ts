/**
 * @domain subdomain: Process Management
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * Manages the lifecycle of the PTY daemon from the server side:
 * start, health-check, and stop.
 */

import { existsSync, readFileSync, unlinkSync } from 'fs';
import { resolve } from 'path';

import { sleep, waitFor } from '@funny/shared/async';
import { buildChildEnv } from '@funny/shared/lib/child-env';

import { DATA_DIR } from '../lib/data-dir.js';
import { log } from '../lib/logger.js';

const SOCKET_PATH = resolve(DATA_DIR, 'pty.sock');
const PID_FILE = resolve(DATA_DIR, 'pty-daemon.pid');
const LOG_FILE = resolve(DATA_DIR, 'pty-daemon.log');

/** Path to the daemon entry point (resolved relative to this file). */
const DAEMON_ENTRY = resolve(import.meta.dir, 'pty-daemon.ts');

export { SOCKET_PATH };

/**
 * How long a daemon may take to exit after SIGTERM before it is killed. It first
 * ends its shells, which takes up to about 1.5 s (`endShells` in `pty-shell-end.ts`).
 */
const TERM_WAIT_MS = 3000;

/** Prevent concurrent launch attempts. */
let launchInProgress: Promise<boolean> | null = null;

/**
 * Check if the daemon process is alive by reading the PID file
 * and sending signal 0.
 */
function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Read the daemon PID from the PID file.
 * Returns null if the file doesn't exist or is invalid.
 */
function readPid(): number | null {
  try {
    if (!existsSync(PID_FILE)) return null;
    const pid = parseInt(readFileSync(PID_FILE, 'utf-8').trim(), 10);
    return Number.isFinite(pid) ? pid : null;
  } catch {
    return null;
  }
}

/**
 * Kill any stale (unresponsive) daemon process and clean up files.
 * Only called when isDaemonRunning() returned false — meaning the daemon
 * is either dead or not responding to pings.
 */
function cleanupStale(): void {
  const pid = readPid();
  if (pid && isProcessAlive(pid)) {
    log.info('Killing unresponsive daemon process', {
      namespace: 'pty-daemon-launcher',
      pid,
    });
    try {
      process.kill(pid, 'SIGTERM');
    } catch {}
  }
  try {
    if (existsSync(PID_FILE)) unlinkSync(PID_FILE);
  } catch {}
  try {
    if (existsSync(SOCKET_PATH)) unlinkSync(SOCKET_PATH);
  } catch {}
}

/**
 * Check if the daemon is currently running and responsive.
 */
export async function isDaemonRunning(): Promise<boolean> {
  const pid = readPid();
  if (!pid || !isProcessAlive(pid)) {
    return false;
  }

  // PID is alive, verify socket is connectable
  if (!existsSync(SOCKET_PATH)) {
    return false;
  }

  // Try a quick ping/pong
  try {
    // Times out (rejects) after 2s; the catch below maps that to `false`.
    const connected = await waitFor<boolean>(
      (resolve) => {
        void Bun.connect({
          unix: SOCKET_PATH,
          socket: {
            open(socket) {
              socket.write(JSON.stringify({ cmd: 'ping' }) + '\n');
            },
            data(socket, data) {
              const str = data.toString();
              if (str.includes('"pong"')) {
                resolve(true);
                socket.end();
              }
            },
            close() {
              resolve(false);
            },
            error() {
              resolve(false);
            },
          },
        });
        return () => {};
      },
      { timeoutMs: 2000 },
    );

    return connected;
  } catch {
    return false;
  }
}

/**
 * Start the daemon if not already running.
 * Returns true if daemon is running after this call.
 *
 * Uses a lock to prevent concurrent launches from spawning
 * multiple daemon processes (which leads to process leaks).
 */
export function ensureDaemonRunning(): Promise<boolean> {
  if (launchInProgress) return launchInProgress;
  launchInProgress = doEnsureDaemonRunning().finally(() => {
    launchInProgress = null;
  });
  return launchInProgress;
}

async function doEnsureDaemonRunning(): Promise<boolean> {
  // Check if already running
  if (await isDaemonRunning()) {
    log.info('PTY daemon already running', {
      namespace: 'pty-daemon-launcher',
      pid: readPid(),
    });
    return true;
  }

  // Kill any leftover daemon process and clean up stale files
  cleanupStale();

  log.info('Starting PTY daemon', {
    namespace: 'pty-daemon-launcher',
    entry: DAEMON_ENTRY,
  });

  try {
    // Redirect daemon stderr to a log file so startup errors are visible
    const proc = Bun.spawn(['bun', 'run', DAEMON_ENTRY], {
      stdio: ['ignore', 'ignore', Bun.file(LOG_FILE)],
      env: buildChildEnv({ FUNNY_DATA_DIR: DATA_DIR }),
    });

    // Detach — don't keep server alive waiting for daemon
    proc.unref();

    // Wait for daemon to be ready (socket appears + responds to ping)
    const maxWaitMs = 10000;
    const startTime = Date.now();

    while (Date.now() - startTime < maxWaitMs) {
      await sleep(200);

      // If the process already exited, no point waiting
      if (proc.exitCode !== null) {
        log.error('PTY daemon process exited during startup', {
          namespace: 'pty-daemon-launcher',
          exitCode: proc.exitCode,
          logFile: LOG_FILE,
        });
        return false;
      }

      if (await isDaemonRunning()) {
        log.info('PTY daemon started successfully', {
          namespace: 'pty-daemon-launcher',
          pid: readPid(),
        });
        return true;
      }
    }

    // Timeout — kill the process we just spawned to avoid leaking it
    try {
      proc.kill();
    } catch {}

    log.error('PTY daemon failed to start within timeout', {
      namespace: 'pty-daemon-launcher',
      logFile: LOG_FILE,
    });
    return false;
  } catch (err: any) {
    log.error('Failed to start PTY daemon', {
      namespace: 'pty-daemon-launcher',
      error: err?.message,
    });
    return false;
  }
}

/**
 * Stop the daemon gracefully.
 */
export async function stopDaemon(): Promise<void> {
  const pid = readPid();
  if (!pid || !isProcessAlive(pid)) {
    cleanupStale();
    return;
  }

  // Try graceful shutdown via socket
  if (existsSync(SOCKET_PATH)) {
    try {
      // A timed-out shutdown request is not an error: still check whether the process exited.
      const timedOut = new Error('PTY daemon shutdown request timed out');
      await waitFor<void>(
        (resolve) => {
          void Bun.connect({
            unix: SOCKET_PATH,
            socket: {
              open(socket) {
                socket.write(JSON.stringify({ cmd: 'shutdown' }) + '\n');
              },
              close() {
                resolve();
              },
              error() {
                resolve();
              },
              data() {},
            },
          });
          return () => {};
        },
        { timeoutMs: 3000, timeoutError: () => timedOut },
      ).catch((err) => {
        if (err !== timedOut) throw err;
      });

      // Wait briefly for process to exit
      await sleep(500);

      if (!isProcessAlive(pid)) {
        log.info('PTY daemon stopped gracefully', { namespace: 'pty-daemon-launcher' });
        cleanupStale();
        return;
      }
    } catch {
      // Fall through to SIGTERM
    }
  }

  // Force kill
  try {
    process.kill(pid, 'SIGTERM');
    const deadline = Date.now() + TERM_WAIT_MS;
    while (isProcessAlive(pid) && Date.now() < deadline) await sleep(100);

    if (isProcessAlive(pid)) {
      process.kill(pid, 'SIGKILL');
    }
  } catch {}

  cleanupStale();
  log.info('PTY daemon stopped', { namespace: 'pty-daemon-launcher' });
}

/**
 * @domain subdomain: Process Management
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * Persistent PTY daemon — runs as a standalone Bun process that owns all PTY
 * shell processes. Survives server restarts so terminals stay alive.
 *
 * Communicates with the funny server via Unix domain socket using NDJSON.
 * Each PTY session has a headless xterm.js instance for state capture.
 *
 * Usage: bun run packages/runtime/src/services/pty-daemon.ts
 */

import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { resolve } from 'path';

import { SerializeAddon } from '@xterm/addon-serialize';
import { Terminal as HeadlessTerminal } from '@xterm/headless';
import type { Subprocess } from 'bun';

import { endShells } from './pty-shell-end.js';
import { NdjsonLineDecoder, SocketWriteQueue } from './pty-socket-framing.js';

// ── Configuration ────────────────────────────────────────────────────

const DATA_DIR = process.env.FUNNY_DATA_DIR
  ? resolve(process.env.FUNNY_DATA_DIR)
  : resolve(homedir(), '.funny');

mkdirSync(DATA_DIR, { recursive: true });

const SOCKET_PATH = resolve(DATA_DIR, 'pty.sock');
const PID_FILE = resolve(DATA_DIR, 'pty-daemon.pid');
const IDLE_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes

// Standalone daemon process — use stderr for logging (no access to project logger)
const daemonLog = (...args: unknown[]) => process.stderr.write(`${args.join(' ')}\n`);

// ── Types ────────────────────────────────────────────────────────────

interface DaemonSession {
  id: string;
  proc: Subprocess;
  headless: InstanceType<typeof HeadlessTerminal>;
  serialize: SerializeAddon;
  cwd: string;
  shell: string;
  cols: number;
  rows: number;
}

interface SpawnCmd {
  cmd: 'spawn';
  id: string;
  cwd: string;
  cols: number;
  rows: number;
  shell?: string;
  env?: Record<string, string>;
}

interface WriteCmd {
  cmd: 'write';
  id: string;
  data: string;
}

interface ResizeCmd {
  cmd: 'resize';
  id: string;
  cols: number;
  rows: number;
}

interface KillCmd {
  cmd: 'kill';
  id: string;
}

interface ListCmd {
  cmd: 'list';
}

interface CaptureCmd {
  cmd: 'capture';
  id: string;
}

interface ShutdownCmd {
  cmd: 'shutdown';
}

interface PingCmd {
  cmd: 'ping';
}

interface SignalCmd {
  cmd: 'signal';
  id: string;
  signal: number;
}

/** What a client sends the daemon, one NDJSON line each. */
export type DaemonCommand =
  | SpawnCmd
  | WriteCmd
  | ResizeCmd
  | KillCmd
  | ListCmd
  | CaptureCmd
  | ShutdownCmd
  | PingCmd
  | SignalCmd;

/** What the daemon writes to its clients, one NDJSON line each. */
type DaemonEvent =
  | { evt: 'spawned'; id: string }
  | { evt: 'data'; id: string; data: string }
  | { evt: 'exit'; id: string; exitCode: number }
  | { evt: 'error'; id: string; error: string }
  | { evt: 'sessions'; sessions: ReturnType<typeof listSessions> }
  | { evt: 'captured'; id: string; state: string | null }
  | { evt: 'pong' };

// ── Session Management ───────────────────────────────────────────────

const sessions = new Map<string, DaemonSession>();
/** The ends of killed shells still in progress; shutdown waits for them. */
const endings = new Set<Promise<void>>();
let shuttingDown = false;
const clients = new Set<import('bun').Socket>();
let idleTimer: ReturnType<typeof setTimeout> | null = null;

/** Per-client socket framing: NDJSON line reader + backpressure-aware writer. */
interface ClientFraming {
  reader: NdjsonLineDecoder;
  writer: SocketWriteQueue;
}
const framing = new WeakMap<import('bun').Socket, ClientFraming>();

function sendTo(socket: import('bun').Socket, msg: DaemonEvent): void {
  writeLine(socket, JSON.stringify(msg) + '\n');
}

function writeLine(socket: import('bun').Socket, line: string): void {
  const writer = framing.get(socket)?.writer;
  if (!writer) return;
  try {
    if (!writer.write(line)) {
      // The client stopped reading; drop it rather than buffer without bound.
      // It reconnects and restores its terminals from a capture.
      daemonLog(`[pty-daemon] Client write queue full (${writer.pendingBytes} bytes) — closing`);
      socket.end();
    }
  } catch {
    // Client gone, will be cleaned up
  }
}

function broadcast(msg: DaemonEvent): void {
  const line = JSON.stringify(msg) + '\n';
  for (const client of clients) writeLine(client, line);
}

// Defense-in-depth allowlist. The pty-manager (server) validates shellId
// against its detected-shells list before forwarding to the daemon, but
// the daemon listens on a Unix socket and should not trust arbitrary
// shell ids from anyone that can reach it. Only bare names matching this
// allowlist are resolved via `command -v`; anything else falls back to
// the system default shell.
const ALLOWED_SHELL_IDS = new Set([
  'bash',
  'zsh',
  'fish',
  'sh',
  'dash',
  'ksh',
  'tcsh',
  'csh',
  'nushell',
  'nu',
  'elvish',
]);

function resolveShell(shellId?: string): string {
  const defaultShell = process.env.SHELL || 'bash';
  if (!shellId || shellId === 'default') return defaultShell;
  if (!ALLOWED_SHELL_IDS.has(shellId)) {
    daemonLog(`[pty-daemon] Rejected unknown shell id '${shellId}' — using default`);
    return defaultShell;
  }
  try {
    const r = Bun.spawnSync(['sh', '-c', `command -v "${shellId}"`], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    if (r.exitCode === 0) {
      const path = r.stdout.toString().trim();
      if (path) return path;
    }
  } catch {
    // fall through
  }
  daemonLog(`[pty-daemon] Shell '${shellId}' not on PATH — using default`);
  return defaultShell;
}

function refuseSpawn(cmd: SpawnCmd): void {
  broadcast({ evt: 'error', id: cmd.id, error: 'The PTY daemon is shutting down' });
}

function spawnSession(cmd: SpawnCmd): void {
  const existing = sessions.get(cmd.id);
  if (existing) {
    // Adopt the existing session instead of erroring. This handles clients
    // that send spawn with an ID whose session is still alive in the daemon
    // (e.g. after a runtime restart that lost activeSessions, a strict-mode
    // double-mount, or a reconnect). Resize to the new client's dimensions
    // and replay the serialized terminal state.
    const cols = cmd.cols || existing.cols;
    const rows = cmd.rows || existing.rows;
    if (cols !== existing.cols || rows !== existing.rows) {
      try {
        existing.proc.terminal?.resize(cols, rows);
        existing.headless.resize(cols, rows);
        existing.cols = cols;
        existing.rows = rows;
      } catch (err: any) {
        daemonLog(`[pty-daemon] Adopt resize failed: ${cmd.id}`, err?.message);
      }
    }

    broadcast({ evt: 'spawned', id: cmd.id });
    try {
      const state = existing.serialize.serialize();
      if (state) broadcast({ evt: 'data', id: cmd.id, data: state });
    } catch (err: any) {
      daemonLog(`[pty-daemon] Adopt serialize failed: ${cmd.id}`, err?.message);
    }
    daemonLog(`[pty-daemon] Session adopted on duplicate spawn: ${cmd.id}`);
    return;
  }

  const shell = resolveShell(cmd.shell);
  const cols = cmd.cols || 80;
  const rows = cmd.rows || 24;
  const cwd = cmd.cwd || process.cwd();

  try {
    const headless = new HeadlessTerminal({
      cols,
      rows,
      scrollback: 5000,
      allowProposedApi: true,
    });
    const serialize = new SerializeAddon();
    headless.loadAddon(serialize);

    // Build a clean environment for user shell sessions.
    // Remove node_modules/.bin entries from PATH — these leak from the Bun
    // server/daemon process and can shadow user tools (e.g. npx → bunx shim).
    // Secrets (security M8): this file is copied verbatim to dist/ and run
    // standalone, so it cannot import @funny/shared. Its own process.env is
    // already scrubbed — pty-daemon-launcher spawns it with buildChildEnv().
    const mergedEnv = { ...process.env, ...(cmd.env || {}) };
    if (mergedEnv.PATH) {
      mergedEnv.PATH = mergedEnv.PATH.split(':')
        .filter((p) => !p.includes('node_modules/.bin'))
        .join(':');
    }

    const id = cmd.id;
    // PTY output chunks can end mid-character; decode as a stream.
    const outputDecoder = new TextDecoder();
    // A killed shell can live on for a moment, while a newer session already has
    // its id: what the old one still prints, and its exit, are not that session's.
    const isCurrent = () => sessions.get(id)?.headless === headless;
    const proc = Bun.spawn([shell, '-l'], {
      cwd,
      env: mergedEnv,
      terminal: {
        cols,
        rows,
        data(_terminal, data) {
          const str = outputDecoder.decode(data, { stream: true });
          if (str.length === 0 || !isCurrent()) return;
          // Track state in headless terminal
          headless.write(str);
          // Broadcast to all connected servers
          broadcast({ evt: 'data', id, data: str });
        },
        exit(_terminal, exitCode) {
          if (!isCurrent()) return;
          broadcast({ evt: 'exit', id, exitCode });
          headless.dispose();
          sessions.delete(id);
          resetIdleTimer();
        },
      },
    });

    sessions.set(id, { id, proc, headless, serialize, cwd, shell, cols, rows });
    broadcast({ evt: 'spawned', id });
    resetIdleTimer();

    daemonLog(`[pty-daemon] Session spawned: ${id} (shell=${shell}, cwd=${cwd})`);
  } catch (err: any) {
    broadcast({ evt: 'error', id: cmd.id, error: err?.message ?? 'Failed to spawn' });
    daemonLog(`[pty-daemon] Spawn failed: ${cmd.id}`, err?.message);
  }
}

function writeToSession(id: string, data: string): void {
  const session = sessions.get(id);
  if (session) {
    try {
      session.proc.terminal?.write(data);
    } catch (err: any) {
      daemonLog(`[pty-daemon] Write failed: ${id}`, err?.message);
    }
  }
}

function resizeSession(id: string, cols: number, rows: number): void {
  const session = sessions.get(id);
  if (session) {
    try {
      session.proc.terminal?.resize(cols, rows);
      session.headless.resize(cols, rows);
      session.cols = cols;
      session.rows = rows;
    } catch (err: any) {
      daemonLog(`[pty-daemon] Resize failed: ${id}`, err?.message);
    }
  }
}

function signalSession(id: string, sig: number): void {
  const session = sessions.get(id);
  if (session) {
    try {
      session.proc.kill(sig);
      daemonLog(`[pty-daemon] Signal ${sig} sent to session: ${id}`);
    } catch (err: any) {
      daemonLog(`[pty-daemon] Signal failed: ${id}`, err?.message);
    }
  }
}

function killSession(id: string): void {
  const session = sessions.get(id);
  if (session) {
    endSessions([session]);
    daemonLog(`[pty-daemon] Session killed: ${id}`);
    resetIdleTimer();
  }
}

/** Forgets the sessions at once, then ends their shells without blocking. */
function endSessions(ended: DaemonSession[]): void {
  for (const session of ended) {
    sessions.delete(session.id);
    session.headless.dispose();
  }
  // The PID of a shell that already ended may belong to another process.
  const shells = ended.flatMap(({ proc }) =>
    proc.exitCode === null && proc.signalCode === null ? [proc.pid] : [],
  );
  const ending = finishEnding(shells, ended).finally(() => endings.delete(ending));
  endings.add(ending);
}

async function finishEnding(shells: number[], ended: DaemonSession[]): Promise<void> {
  try {
    await endShells(shells);
    // Frees the PTY even if a background job still holds the other side.
    for (const { proc } of ended) proc.terminal?.close();
  } catch (err: any) {
    daemonLog('[pty-daemon] Ending shells failed:', err?.message);
  }
}

function listSessions(): Array<{
  id: string;
  cwd: string;
  shell: string;
  cols: number;
  rows: number;
}> {
  return Array.from(sessions.values()).map((s) => ({
    id: s.id,
    cwd: s.cwd,
    shell: s.shell,
    cols: s.cols,
    rows: s.rows,
  }));
}

function captureSession(id: string): string | null {
  const session = sessions.get(id);
  if (!session) return null;
  try {
    return session.serialize.serialize();
  } catch (err: any) {
    daemonLog(`[pty-daemon] Capture failed: ${id}`, err?.message);
    return null;
  }
}

// ── Idle Timer ───────────────────────────────────────────────────────

function resetIdleTimer(): void {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }

  if (sessions.size === 0 && clients.size === 0) {
    idleTimer = setTimeout(() => {
      daemonLog('[pty-daemon] Idle timeout — shutting down');
      void gracefulShutdown();
    }, IDLE_TIMEOUT_MS);
  }
}

// ── Command Handler ──────────────────────────────────────────────────

function handleCommand(socket: import('bun').Socket, msg: DaemonCommand): void {
  switch (msg.cmd) {
    case 'spawn':
      if (shuttingDown) refuseSpawn(msg);
      else spawnSession(msg);
      break;
    case 'write':
      writeToSession(msg.id, msg.data);
      break;
    case 'resize':
      resizeSession(msg.id, msg.cols, msg.rows);
      break;
    case 'signal':
      signalSession(msg.id, msg.signal);
      break;
    case 'kill':
      killSession(msg.id);
      break;
    case 'list':
      sendTo(socket, { evt: 'sessions', sessions: listSessions() });
      break;
    case 'capture':
      sendTo(socket, { evt: 'captured', id: msg.id, state: captureSession(msg.id) });
      break;
    case 'ping':
      sendTo(socket, { evt: 'pong' });
      break;
    case 'shutdown':
      daemonLog('[pty-daemon] Shutdown requested');
      void gracefulShutdown();
      break;
  }
}

// ── Socket Server ────────────────────────────────────────────────────

// Remove stale socket file
if (existsSync(SOCKET_PATH)) {
  try {
    unlinkSync(SOCKET_PATH);
  } catch {
    // May fail if another daemon is running — will error on listen
  }
}

const server = Bun.listen({
  unix: SOCKET_PATH,
  socket: {
    open(socket) {
      clients.add(socket);
      framing.set(socket, {
        reader: new NdjsonLineDecoder(),
        writer: new SocketWriteQueue(socket),
      });
      resetIdleTimer();
      daemonLog(`[pty-daemon] Client connected (total: ${clients.size})`);
    },

    data(socket, data) {
      const reader = framing.get(socket)?.reader;
      if (!reader) return;
      for (const line of reader.push(data)) {
        try {
          // SAFETY: unchecked; the only client is PtyBackendDaemon.send, which
          // writes one JSON-encoded DaemonCommand per line on this private
          // socket. handleCommand ignores an unknown `cmd`, and a line that is
          // not JSON is logged by the catch below.
          const msg = JSON.parse(line) as DaemonCommand;
          handleCommand(socket, msg);
        } catch {
          daemonLog(`[pty-daemon] Invalid message: ${line.slice(0, 200)}`);
        }
      }
    },

    drain(socket) {
      framing.get(socket)?.writer.drain();
    },

    close(socket) {
      clients.delete(socket);
      framing.delete(socket);
      resetIdleTimer();
      daemonLog(`[pty-daemon] Client disconnected (total: ${clients.size})`);
    },

    error(_socket, error) {
      daemonLog('[pty-daemon] Socket error:', error.message);
    },
  },
});

// ── PID File ─────────────────────────────────────────────────────────

writeFileSync(PID_FILE, String(process.pid));

// ── Graceful Shutdown ────────────────────────────────────────────────

/**
 * Ends every shell, the ones of an earlier `kill` included, then exits. Clients
 * stay connected until then: their socket closing means that the daemon is gone.
 */
async function gracefulShutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  daemonLog('[pty-daemon] Shutting down...');

  // Before the wait, and only if still ours: a new daemon may start during it.
  removeOwnFiles();
  try {
    server.stop();
  } catch {}

  endSessions([...sessions.values()]);
  await Promise.all(endings);
  process.exit(0);
}

function removeOwnFiles(): void {
  try {
    if (readFileSync(PID_FILE, 'utf-8').trim() !== String(process.pid)) return;
    unlinkSync(PID_FILE);
    unlinkSync(SOCKET_PATH);
  } catch {
    // The launcher already removed them
  }
}

process.on('SIGTERM', () => void gracefulShutdown());
process.on('SIGINT', () => void gracefulShutdown());

// ── Startup ──────────────────────────────────────────────────────────

daemonLog(`[pty-daemon] Started (pid=${process.pid})`);
daemonLog(`[pty-daemon] Socket: ${SOCKET_PATH}`);
daemonLog(`[pty-daemon] PID file: ${PID_FILE}`);

resetIdleTimer();

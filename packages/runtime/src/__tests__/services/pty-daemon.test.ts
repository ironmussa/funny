/**
 * Runs the real PTY daemon as its own process, with a temporary data directory,
 * and talks to it over its Unix socket, as the runner does.
 *
 * The backend is not used on Windows, so neither are these tests.
 */

import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { waitFor } from '@funny/test-kit';

import type { DaemonCommand } from '../../services/pty-daemon.js';
import { NdjsonLineDecoder } from '../../services/pty-socket-framing.js';

const DAEMON_ENTRY = join(import.meta.dir, '../../services/pty-daemon.ts');
const DEADLINE = { timeout: 10_000, interval: 20 };
/** Well above the daemon's wait before SIGKILL. */
const GONE_DEADLINE = { timeout: 6_000, interval: 20 };
// Above every deadline, so a failure is an assertion and never a timeout.
setDefaultTimeout(40_000);

interface DaemonEvent {
  evt: string;
  id?: string;
  data?: string;
  state?: string | null;
  sessions?: { id: string }[];
}

interface Client {
  events: DaemonEvent[];
  send(command: DaemonCommand): void;
  /** Sends `command` and returns the first `evt` that arrives after it. */
  ask(command: DaemonCommand, evt: string): Promise<DaemonEvent>;
  sessionIds(): Promise<string[]>;
  close(): void;
}

let dataDir: string;
let daemon: Bun.Subprocess;
/** Every process a test learned the PID of: killed after it, whatever its result. */
let seenPids: number[];
let clients: Client[];

const socketPath = () => join(dataDir, 'pty.sock');
const pidFile = () => join(dataDir, 'pty-daemon.pid');

/** A zombie counts as gone: a container without an init never reaps an orphan. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    return !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch {
    // No /proc (macOS), or the process ended just now.
    return !existsSync('/proc/self');
  }
}

async function expectGone(...pids: number[]): Promise<void> {
  await waitFor(() => expect(pids.filter(isAlive)).toEqual([]), GONE_DEADLINE);
}

async function connect(): Promise<Client> {
  const events: DaemonEvent[] = [];
  const reader = new NdjsonLineDecoder();
  const socket = await Bun.connect({
    unix: socketPath(),
    socket: {
      data(_socket, chunk) {
        for (const line of reader.push(chunk)) events.push(JSON.parse(line));
      },
    },
  });
  const client: Client = {
    events,
    send: (command) => void socket.write(JSON.stringify(command) + '\n'),
    async ask(command, evt) {
      const from = events.length;
      client.send(command);
      return waitFor(() => {
        const answer = events.slice(from).find((event) => event.evt === evt);
        if (!answer) throw new Error(`No '${evt}' event after '${command.cmd}'`);
        return answer;
      }, DEADLINE);
    },
    async sessionIds() {
      const { sessions = [] } = await client.ask({ cmd: 'list' }, 'sessions');
      return sessions.map((session) => session.id);
    },
    close: () => void socket.end(),
  };
  clients.push(client);
  return client;
}

/**
 * Types `line` in the session, which must print `<label>=<pid>`, and returns the
 * PID. The echo of the typed line shows `$$`, never digits, so it cannot match.
 */
async function pidPrintedBy(
  client: Client,
  id: string,
  line: string,
  label: string,
): Promise<number> {
  const from = client.events.length;
  client.send({ cmd: 'write', id, data: `${line}\n` });
  const pid = await waitFor(() => {
    const output = client.events
      .slice(from)
      .filter((event) => event.evt === 'data' && event.id === id)
      .map((event) => event.data)
      .join('');
    const match = new RegExp(`${label}=(\\d+)\\r?\\n`).exec(output);
    if (!match) throw new Error(`'${label}' was not printed. Output: ${output}`);
    return Number(match[1]);
  }, DEADLINE);
  seenPids.push(pid);
  return pid;
}

function spawnBash(client: Client, id: string): void {
  client.send({
    cmd: 'spawn',
    id,
    cwd: dataDir,
    cols: 200,
    rows: 24,
    shell: 'bash',
    // The user's own profile must not run, nor its history file be written.
    env: { HOME: dataDir, HISTFILE: '' },
  });
}

const shellPid = (client: Client, id: string) =>
  pidPrintedBy(client, id, 'echo "SHELL_PID=$$"', 'SHELL_PID');

/** Leaves a long command running in the session's foreground. */
const foregroundChildPid = (client: Client, id: string) =>
  pidPrintedBy(client, id, `sh -c 'echo "CHILD_PID=$$"; exec sleep 300'`, 'CHILD_PID');

/** Starts a shell with a foreground child; `setup` runs in the shell first. */
async function startBusyShell(client: Client, id: string, setup = ':') {
  spawnBash(client, id);
  client.send({ cmd: 'write', id, data: `${setup}\n` });
  const shell = await shellPid(client, id);
  const child = await foregroundChildPid(client, id);
  return { shell, child };
}

/** Ignored signals are inherited, so the foreground child ignores them too. */
const IGNORE_POLITE_SIGNALS = "trap '' HUP TERM INT";

describe.skipIf(process.platform === 'win32')('PTY daemon', () => {
  beforeEach(async () => {
    seenPids = [];
    clients = [];
    dataDir = mkdtempSync(join(tmpdir(), 'pty-daemon-'));
    daemon = Bun.spawn([process.execPath, 'run', DAEMON_ENTRY], {
      env: { ...process.env, FUNNY_DATA_DIR: dataDir },
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    // The PID file is written once the socket listens.
    await waitFor(() => expect(existsSync(pidFile())).toBe(true), DEADLINE);
  });

  afterEach(async () => {
    for (const client of clients) client.close();
    daemon.kill('SIGKILL');
    await daemon.exited;
    for (const pid of seenPids) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Already gone, which is what most tests check.
      }
    }
    rmSync(dataDir, { recursive: true, force: true });
  });

  test('kill ends the shell and the child in its foreground', async () => {
    const client = await connect();
    const { shell, child } = await startBusyShell(client, 'a');

    client.send({ cmd: 'kill', id: 'a' });

    await expectGone(shell, child);
    expect(await client.sessionIds()).toEqual([]);
  });

  test('kill ends a shell and a child that ignore polite signals, and serves others meanwhile', async () => {
    const client = await connect();
    spawnBash(client, 'other');
    const other = await shellPid(client, 'other');
    const { shell, child } = await startBusyShell(client, 'a', IGNORE_POLITE_SIGNALS);

    client.send({ cmd: 'kill', id: 'a' });

    expect(await client.sessionIds()).toEqual(['other']);
    // Answered during the wait, not after it.
    expect(isAlive(shell)).toBe(true);
    const newcomer = await connect();
    expect(await shellPid(newcomer, 'other')).toBe(other);

    await expectGone(shell, child);
    expect(isAlive(other)).toBe(true);
  });

  test('kill ends every shell nested in the foreground', async () => {
    const client = await connect();
    const outer = await startShellWithNestedShell(client, 'a');
    const child = await foregroundChildPid(client, 'a');

    client.send({ cmd: 'kill', id: 'a' });

    await expectGone(outer.shell, outer.nested, child);
  });

  test('the late exit of a killed shell leaves a newer session with its id alone', async () => {
    const client = await connect();
    const old = await startBusyShell(client, 'a', IGNORE_POLITE_SIGNALS);

    client.send({ cmd: 'kill', id: 'a' });
    spawnBash(client, 'a');
    const newer = await shellPid(client, 'a');
    expect(newer).not.toBe(old.shell);

    await expectGone(old.shell, old.child);
    // The new shell still answers, so anything the old exit caused has arrived.
    expect(await shellPid(client, 'a')).toBe(newer);
    expect(await client.sessionIds()).toEqual(['a']);
    expect(client.events.filter((event) => event.evt === 'exit')).toEqual([]);
    const { state } = await client.ask({ cmd: 'capture', id: 'a' }, 'captured');
    expect(state).toContain(`SHELL_PID=${newer}`);
  });

  test('a shell that exits by itself is reported and forgotten', async () => {
    const client = await connect();
    spawnBash(client, 'a');
    const shell = await shellPid(client, 'a');

    await client.ask({ cmd: 'write', id: 'a', data: 'exit\n' }, 'exit');

    await expectGone(shell);
    expect(await client.sessionIds()).toEqual([]);
  });

  test('a second spawn with the id of a live session keeps its shell', async () => {
    const client = await connect();
    spawnBash(client, 'a');
    const first = await shellPid(client, 'a');

    spawnBash(client, 'a');

    expect(await shellPid(client, 'a')).toBe(first);
    expect(await client.sessionIds()).toEqual(['a']);
  });

  test('a client that comes back finds its session and its screen', async () => {
    const before = await connect();
    spawnBash(before, 'a');
    const shell = await shellPid(before, 'a');
    before.close();

    const after = await connect();

    expect(await after.sessionIds()).toEqual(['a']);
    const { state } = await after.ask({ cmd: 'capture', id: 'a' }, 'captured');
    expect(state).toContain(`SHELL_PID=${shell}`);
    expect(await shellPid(after, 'a')).toBe(shell);
  });

  test.each(['shutdown', 'SIGTERM', 'SIGINT'] as const)(
    '%s leaves no shell, no child, no socket and no PID file',
    async (how) => {
      const client = await connect();
      const plain = await startBusyShell(client, 'plain');
      const stubborn = await startBusyShell(client, 'stubborn', IGNORE_POLITE_SIGNALS);
      const killed = await startBusyShell(client, 'killed', IGNORE_POLITE_SIGNALS);
      client.send({ cmd: 'kill', id: 'killed' });
      // Answered after the kill was taken, so 'killed' is in its wait.
      expect(await client.sessionIds()).toEqual(['plain', 'stubborn']);

      if (how === 'shutdown') client.send({ cmd: 'shutdown' });
      else daemon.kill(how);

      await waitFor(() => expect(daemon.exitCode).toBe(0), DEADLINE);
      const pids = [plain, stubborn, killed].flatMap(({ shell, child }) => [shell, child]);
      await expectGone(...pids);
      expect(existsSync(socketPath())).toBe(false);
      expect(existsSync(pidFile())).toBe(false);
    },
  );
});

/** A shell inside the session's shell, both ignoring the polite signals. */
async function startShellWithNestedShell(client: Client, id: string) {
  spawnBash(client, id);
  client.send({ cmd: 'write', id, data: `${IGNORE_POLITE_SIGNALS}\n` });
  const shell = await shellPid(client, id);
  client.send({ cmd: 'write', id, data: 'bash --norc\n' });
  const nested = await waitFor(async () => {
    const pid = await shellPid(client, id);
    expect(pid).not.toBe(shell);
    return pid;
  }, DEADLINE);
  return { shell, nested };
}

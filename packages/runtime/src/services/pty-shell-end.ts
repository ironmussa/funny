/**
 * @domain subdomain: Process Management
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * Ends the shells of the PTY daemon (`pty-daemon.ts`) and what runs in their
 * foreground.
 *
 * An interactive shell ignores SIGTERM and gives each job a process group of its
 * own, so a signal to the shell alone ends neither. This sends SIGHUP, what a
 * terminal sends when it closes, to every group involved, then SIGKILL to the
 * groups still alive after a short wait.
 *
 * Background jobs are not looked for: the shell passes its SIGHUP on to them,
 * and one started with `nohup` or `disown` outlives its terminal on purpose.
 *
 * This file is copied next to `pty-daemon.ts` in `dist/` (see `build.ts`), so
 * it must stay standalone: no workspace packages.
 */

import { readdir, readFile } from 'fs/promises';

/** How long a process may take to end after SIGHUP. */
const POLITE_WAIT_MS = 1000;
/** How long to wait for the kernel to remove what got SIGKILL. */
const KILL_WAIT_MS = 500;
const POLL_MS = 25;
const PS_TIMEOUT_MS = 500;

interface ProcessRow {
  pid: number;
  ppid: number;
  /** Process group. */
  pgid: number;
  /** Foreground process group of the process's terminal. */
  tpgid: number;
}

/**
 * Ends `shells` (PIDs of live shells, each the leader of its own session) and
 * their foreground processes. It resolves once they are gone, in about 1.5 s at
 * most plus the time to list the processes. `stopDaemon` in
 * `pty-daemon-launcher.ts` allows more than that before it kills the daemon.
 */
export async function endShells(shells: readonly number[]): Promise<void> {
  if (shells.length === 0) return;
  const groups = await groupsOf(shells);
  signalGroups(groups, 'SIGHUP');
  await waitForGroups(groups, POLITE_WAIT_MS);
  if (groups.size === 0) return;

  // A shell that stayed may have started another command since the first look.
  const remaining = shells.filter((pid) => groups.has(pid));
  for (const pgid of await groupsOf(remaining)) groups.add(pgid);
  signalGroups(groups, 'SIGKILL');
  await waitForGroups(groups, KILL_WAIT_MS);
}

/**
 * The process groups to end: each shell's own, its terminal's foreground group,
 * and those between them (a shell started inside the shell, for example).
 */
async function groupsOf(shells: readonly number[]): Promise<Set<number>> {
  const groups = new Set(shells);
  if (shells.length === 0) return groups;
  const rows = await readProcesses();
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  for (const pgid of shells.flatMap((shell) => foregroundGroups(shell, rows, byPid))) {
    groups.add(pgid);
  }
  return groups;
}

function foregroundGroups(
  shell: number,
  rows: ProcessRow[],
  byPid: Map<number, ProcessRow>,
): number[] {
  const foreground = byPid.get(shell)?.tpgid;
  // 0 or -1: the shell has no terminal any more.
  if (foreground === undefined || foreground <= 1) return [];
  const members = rows.filter((row) => row.pgid === foreground);
  return [foreground, ...members.flatMap((row) => groupsUpTo(shell, row, byPid))];
}

/**
 * The groups of `from` and its ancestors below `shell`. Empty when `shell` is
 * not an ancestor: the parents of an orphan are nothing of this terminal.
 */
function groupsUpTo(shell: number, from: ProcessRow, byPid: Map<number, ProcessRow>): number[] {
  const groups: number[] = [];
  const visited = new Set<number>();
  let row: ProcessRow | undefined = from;
  while (row && !visited.has(row.pid)) {
    if (row.pid === shell) return groups;
    visited.add(row.pid);
    groups.push(row.pgid);
    row = byPid.get(row.ppid);
  }
  return [];
}

/** Signals each group and drops from `groups` the ones that cannot be signalled. */
function signalGroups(groups: Set<number>, signal: NodeJS.Signals | 0): void {
  for (const pgid of groups) {
    try {
      process.kill(-pgid, signal);
    } catch {
      // Gone, or another user's (`sudo`), which only its own terminal can end.
      groups.delete(pgid);
    }
  }
}

/** Waits until no group is left, dropping each from `groups` as it ends. */
async function waitForGroups(groups: Set<number>, timeoutMs: number): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  signalGroups(groups, 0);
  while (groups.size > 0 && performance.now() < deadline) {
    await Bun.sleep(POLL_MS);
    signalGroups(groups, 0);
  }
}

/**
 * Every process of the machine, or none when they cannot be listed: then only
 * the shells' own groups are signalled, and the kernel hangs up the foreground.
 */
async function readProcesses(): Promise<ProcessRow[]> {
  try {
    return process.platform === 'linux' ? await readProc() : await readPs();
  } catch {
    return [];
  }
}

/** Linux: read /proc, since a small container image may have no `ps`. */
async function readProc(): Promise<ProcessRow[]> {
  const pids = (await readdir('/proc')).filter((name) => /^\d+$/.test(name));
  const rows = await Promise.all(
    pids.map(async (pid) => {
      const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null);
      if (stat === null) return []; // Ended since the listing.
      // `pid (comm) state ppid pgrp session tty_nr tpgid …`; comm may hold ") ".
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      return [
        {
          pid: Number(pid),
          ppid: Number(fields[1]),
          pgid: Number(fields[2]),
          tpgid: Number(fields[5]),
        },
      ];
    }),
  );
  return rows.flat();
}

/** macOS and the BSDs. */
async function readPs(): Promise<ProcessRow[]> {
  const ps = Bun.spawn(['ps', '-A', '-o', 'pid=,ppid=,pgid=,tpgid='], {
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: PS_TIMEOUT_MS,
  });
  const output = await new Response(ps.stdout).text();
  return Array.from(output.matchAll(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)/gm), (match) => {
    const [pid, ppid, pgid, tpgid] = match.slice(1).map(Number);
    return { pid, ppid, pgid, tpgid };
  });
}

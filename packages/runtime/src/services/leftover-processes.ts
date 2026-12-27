/**
 * @domain subdomain: Process Management
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: infrastructure
 *
 * Processes a thread's agent started inside a folder and left running (a dev
 * server put in the background with `&`): they are in no list of funny's
 * commands or terminals, and a file they hold open keeps the folder from being
 * removed. Found through /proc, so this does nothing outside Linux.
 */
import { readdir, readFile, readlink, realpath } from 'fs/promises';

import { isPathWithin } from '../utils/path-scope.js';

/** In the environment of everything an agent starts (`browserOpenEnv`). */
const THREAD_ENV_PREFIX = 'FUNNY_THREAD_ID=';
/** What the kernel adds to the working directory of a process once it is deleted. */
const DELETED_SUFFIX = ' (deleted)';
const EXIT_POLL_MS = 50;

async function parentOf(pid: number): Promise<number> {
  const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '');
  // `pid (comm) state ppid …`; comm may hold spaces and parentheses.
  const ppid = Number(
    stat
      .slice(stat.lastIndexOf(')') + 2)
      .split(' ')
      .at(1),
  );
  return Number.isInteger(ppid) ? ppid : 0;
}

/** This process and its ancestors: an agent may have started this very runner. */
async function ownLine(): Promise<Set<number>> {
  const line = new Set<number>();
  for (let pid = process.pid; pid > 1 && !line.has(pid); pid = await parentOf(pid)) line.add(pid);
  return line;
}

interface Leftover {
  pid: number;
  command: string;
}

async function leftoverAt(pid: number, folders: string[]): Promise<Leftover | null> {
  try {
    const cwd = await readlink(`/proc/${pid}/cwd`);
    const folder = cwd.endsWith(DELETED_SUFFIX) ? cwd.slice(0, -DELETED_SUFFIX.length) : cwd;
    if (!folders.some((dir) => isPathWithin(folder, dir))) return null;
    // Without the mark it is the user's own (an editor, their terminal).
    const env = await readFile(`/proc/${pid}/environ`, 'utf8');
    if (!env.split('\0').some((entry) => entry.startsWith(THREAD_ENV_PREFIX))) return null;
    const args = (await readFile(`/proc/${pid}/cmdline`, 'utf8')).split('\0');
    // The program alone: its arguments can hold a secret, and this is recorded.
    return { pid, command: args[0] || String(pid) };
  } catch {
    return null; // It ended, or belongs to another user.
  }
}

function signal(pid: number, name: NodeJS.Signals | 0): boolean {
  try {
    process.kill(pid, name);
    return true;
  } catch {
    return false;
  }
}

async function findLeftovers(dir: string): Promise<Leftover[]> {
  const names = await readdir('/proc').catch((): string[] => []);
  const folders = [dir, await realpath(dir).catch(() => dir)];
  const own = await ownLine();
  const pids = names.map(Number).filter((pid) => Number.isInteger(pid) && !own.has(pid));
  const found = await Promise.all(pids.map((pid) => leftoverAt(pid, folders)));
  return found.filter((entry) => entry !== null);
}

/**
 * Stops the processes agents left running inside `dir`: SIGTERM, then SIGKILL
 * to those still there after `graceMs`. Resolves to the programs it stopped,
 * once they are gone.
 */
export async function stopLeftoverProcesses(dir: string, graceMs = 3000): Promise<string[]> {
  if (process.platform !== 'linux') return [];
  const found = await findLeftovers(dir);
  const stopped = found.filter(({ pid }) => signal(pid, 'SIGTERM'));
  const waitForExit = async (ms: number): Promise<Leftover[]> => {
    const deadline = Date.now() + ms;
    let alive = stopped.filter(({ pid }) => signal(pid, 0));
    while (alive.length > 0 && Date.now() < deadline) {
      await Bun.sleep(EXIT_POLL_MS);
      alive = alive.filter(({ pid }) => signal(pid, 0));
    }
    return alive;
  };
  const stubborn = await waitForExit(graceMs);
  if (stubborn.length > 0) {
    // Read again, so a number the system gave to a new process is not killed.
    const still = new Set((await findLeftovers(dir)).map(({ pid }) => pid));
    for (const { pid } of stubborn) if (still.has(pid)) signal(pid, 'SIGKILL');
    await waitForExit(500);
  }
  return stopped.map(({ command }) => command);
}

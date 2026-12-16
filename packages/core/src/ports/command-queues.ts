/**
 * Queues for heavy commands on one runner (openspec worktree-setup-queue, D1):
 * per project and queue name, at most `limit` holders at a time, the rest
 * waiting in arrival order. In memory: a runner restart forgets its waiters.
 */
import { realpathSync } from 'fs';
import { resolve } from 'path';

/** Gives the place back. Calling it more than once has no effect. */
export type QueueRelease = () => void;

export interface QueueRequest {
  /** The project checkout; its real path keys the queue. */
  project: string;
  queue: string;
  /** Holders allowed at once; read at each request, the latest wins. */
  limit: number;
  /** Told the 1-based place in line on enqueue and whenever it moves. Not called when granted at once. */
  onPosition?: (position: number) => void;
  /** Aborting a waiter takes it out of the line (the promise rejects). */
  signal?: AbortSignal;
}

export interface QueueSnapshot {
  queue: string;
  holders: number;
  waiting: number;
}

export interface CommandQueues {
  acquire(request: QueueRequest): Promise<QueueRelease>;
  /** Each queue of `project` with its holders and waiters. */
  snapshot(project: string): QueueSnapshot[];
}

interface Waiter {
  limit: number;
  grant: (release: QueueRelease) => void;
  onPosition?: (position: number) => void;
  lastPosition: number;
}

interface Line {
  holders: number;
  waiters: Waiter[];
}

/** The key of a project: its real path, so two spellings share one queue. */
export function projectKey(project: string): string {
  try {
    return realpathSync(project);
  } catch {
    return resolve(project);
  }
}

export function createCommandQueues(): CommandQueues {
  const lines = new Map<string, Line>();
  const keyOf = (project: string, queue: string) => `${projectKey(project)}\0${queue}`;

  const lineOf = (key: string): Line => {
    let line = lines.get(key);
    if (!line) {
      line = { holders: 0, waiters: [] };
      lines.set(key, line);
    }
    return line;
  };

  const releaser = (key: string, line: Line): QueueRelease => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      line.holders -= 1;
      pump(key, line);
    };
  };

  const tellPositions = (line: Line) => {
    line.waiters.forEach((w, i) => {
      if (w.lastPosition !== i + 1) {
        w.lastPosition = i + 1;
        w.onPosition?.(i + 1);
      }
    });
  };

  const pump = (key: string, line: Line) => {
    while (line.waiters.length > 0 && line.holders < line.waiters[0].limit) {
      const next = line.waiters.shift()!;
      line.holders += 1;
      next.grant(releaser(key, line));
    }
    tellPositions(line);
    if (line.holders === 0 && line.waiters.length === 0) lines.delete(key);
  };

  return {
    acquire({ project, queue, limit, onPosition, signal }) {
      const key = keyOf(project, queue);
      const line = lineOf(key);
      const max = Math.max(1, Math.floor(limit));
      if (signal?.aborted) return Promise.reject(abortError(signal));
      if (line.waiters.length === 0 && line.holders < max) {
        line.holders += 1;
        return Promise.resolve(releaser(key, line));
      }
      return new Promise<QueueRelease>((resolvePlace, reject) => {
        const waiter: Waiter = {
          limit: max,
          onPosition,
          lastPosition: 0,
          grant: (release) => {
            signal?.removeEventListener('abort', onAbort);
            resolvePlace(release);
          },
        };
        const onAbort = () => {
          const i = line.waiters.indexOf(waiter);
          if (i < 0) return;
          line.waiters.splice(i, 1);
          reject(abortError(signal!));
          pump(key, line);
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        line.waiters.push(waiter);
        tellPositions(line);
      });
    },

    snapshot(project) {
      const prefix = `${projectKey(project)}\0`;
      const out: QueueSnapshot[] = [];
      for (const [key, line] of lines) {
        if (!key.startsWith(prefix)) continue;
        out.push({
          queue: key.slice(prefix.length),
          holders: line.holders,
          waiting: line.waiters.length,
        });
      }
      return out;
    },
  };
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('Left the queue');
}

/** The runner's queues: every heavy command of this process waits here. */
export const commandQueues: CommandQueues = createCommandQueues();

/** English ordinal of a queue place: 1st, 2nd, 3rd, 4th… */
export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

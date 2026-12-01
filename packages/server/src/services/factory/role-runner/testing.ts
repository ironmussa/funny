/**
 * The role runner's fake adapter (openspec factory-role-runner, D2): role
 * threads in memory, for tests. Imported by tests only.
 *
 * Every launched thread gets the next id and the default end; `threads`
 * holds what each one answers, and any port method can be replaced.
 */

import { err, ok } from 'neverthrow';

import type { RoleLaunchBody, RoleThreadEnd, RoleThreads } from './role-threads.js';

/** One fake thread: how it ends, what it says, and what it says when asked again. */
export interface FakeRoleThread {
  title?: string;
  /** Stored status (`status`); `wait` answers `end` or `{ status }`. */
  status: string | null;
  end?: RoleThreadEnd;
  says: string | null;
  /** The final messages after each follow-up, in order. */
  replies?: string[];
}

const ENDS: ReadonlyArray<RoleThreadEnd['status']> = [
  'completed',
  'failed',
  'stopped',
  'interrupted',
  'missing',
  'stale',
  'cancelled',
  'idle',
];

export interface FakeRoleThreadsOptions {
  /** The ids given to launched threads, in order; `role-1`, `role-2`, … by default. */
  ids?: string[];
  /** What a launched thread is, by default: completed, saying nothing. */
  launched?: (body: RoleLaunchBody) => Partial<FakeRoleThread>;
  /** Threads that already exist (adoptable by their title). */
  existing?: Record<string, FakeRoleThread>;
  /** A launch fails with this message. */
  launchFails?: string;
  /** No follow-up port: the role cannot be asked again. */
  noFollowUp?: boolean;
  /** Replace any port method. */
  overrides?: Partial<RoleThreads>;
}

export function createFakeRoleThreads(options: FakeRoleThreadsOptions = {}) {
  const threads = new Map<string, FakeRoleThread>(Object.entries(options.existing ?? {}));
  const launches: RoleLaunchBody[] = [];
  const released: string[] = [];
  const abandoned: string[] = [];
  const noted: string[] = [];
  const followUps: Array<{ threadId: string; content: string }> = [];
  const ids = [...(options.ids ?? [])];
  let count = 0;

  const port: RoleThreads = {
    launch: async (body) => {
      if (options.launchFails) return err({ message: options.launchFails });
      launches.push(body);
      count += 1;
      const threadId = ids.shift() ?? `role-${count}`;
      threads.set(threadId, {
        title: body.title,
        status: 'completed',
        says: null,
        ...options.launched?.(body),
      });
      return ok({ threadId });
    },
    find: async (prefix) => {
      const matches = [...threads.entries()].filter(([, t]) => t.title?.startsWith(prefix));
      return matches.at(-1)?.[0] ?? null;
    },
    wait: async (threadId) => {
      const thread = threads.get(threadId);
      if (!thread) return { status: 'missing' };
      return thread.end ?? { status: ENDS.find((end) => end === thread.status) ?? 'missing' };
    },
    status: async (threadId) => threads.get(threadId)?.status ?? null,
    finalMessage: async (threadId) => threads.get(threadId)?.says ?? null,
    followUp: options.noFollowUp
      ? undefined
      : {
          send: async (threadId, content) => {
            followUps.push({ threadId, content });
            const thread = threads.get(threadId);
            if (thread?.replies?.length) thread.says = thread.replies.shift() ?? null;
            return ok(undefined);
          },
          completedAt: async () => null,
        },
    abandon: async (threadId) => {
      abandoned.push(threadId);
    },
    release: async (threadId) => {
      released.push(threadId);
    },
    noted: async (threadId) => {
      noted.push(threadId);
    },
    ...options.overrides,
  };

  return { port, threads, launches, released, abandoned, noted, followUps };
}

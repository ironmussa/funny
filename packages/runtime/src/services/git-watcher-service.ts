/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: infrastructure
 * @domain emits: git:changed, git:refs-updated
 *
 * Watches each checkout's git state (HEAD, refs, packed refs, index) for
 * external changes, with gitoxide's repository monitor (one per checkout: the
 * project and every watched worktree). There is no other way to watch: without
 * the native monitor a project is not followed, which is logged once.
 * Per-project lifecycle: starts with the project's first registered thread or
 * the first read of its commit graph (`watchHistory`), and ends when it has
 * neither; a graph once read keeps it until the runner stops, so the graph
 * follows a commit made anywhere, with no agent running.
 *
 * A thread is registered while its agent runs (`startWatching`) and while it is
 * open on a screen (`followOpenThread`, leased by `open-checkout-leases.ts`):
 * two independent reasons, and it goes when neither is left. Only an open
 * thread's files are watched too (`checkout-file-watches.ts`), so an edit
 * nobody staged reaches its git status.
 *
 * On a change it does two things. For the commit graph, it compares every ref
 * of the repository and tells the users who read it or have a thread of the
 * project open (`git:refs-updated`, `history`). For the threads' git status, it emits `git:changed`
 * on the ThreadEventBus only for the threads whose git state moved, compared
 * with a gitoxide ref fingerprint (HEAD, upstream, base branch, index). A
 * commit in one worktree therefore no longer recomputes the status of every
 * thread in the project.
 */

import { access } from 'node:fs/promises';
import { join } from 'path';

import {
  baseBranchRefs,
  getGraphRefsFingerprint,
  getRefFingerprint,
  movedBranches,
  watchRepositoryAsync,
  type RepositoryChange,
  type RepositoryWatch,
} from '@funny/core/git';
import { createConcurrencyLimiter } from '@funny/shared/async';
import { errorMessage } from '@funny/shared/errors';

import { log } from '../lib/logger.js';
import { unwatchFilesOf, watchFilesOf } from './checkout-file-watches.js';
import { gitStatusCache } from './git-runtime-service.js';
import { getServices } from './service-registry.js';
import { shutdownManager, ShutdownPhase } from './shutdown-manager.js';
import { threadEventBus } from './thread-event-bus.js';
import { wsBroker } from './ws-broker.js';

const DEBOUNCE_MS = 300;

/** The checkout of a thread open on a screen. */
export interface OpenCheckout {
  projectId: string;
  projectPath: string;
  threadId: string;
  userId: string;
  worktreePath: string | null;
}

/** What the runner can tell about the checkout while it is open. */
export interface FollowedCheckout {
  /** Its git state (HEAD, refs, index) is followed. */
  followed: boolean;
  /** Edits that are not staged are too. */
  files: boolean;
}

interface ThreadMeta {
  userId: string;
  worktreePath: string | null;
  /** Its agent runs. */
  agent?: boolean;
  /** It is open on a screen. */
  open?: boolean;
  /** Base branch, looked up once on the first refresh (`null` when none). */
  baseBranch?: string | null;
  /** Last ref fingerprint seen; unset until the first refresh. */
  fingerprint?: string;
}

interface ProjectWatcher {
  /** Thread metadata keyed by thread ID */
  threads: Map<string, ThreadMeta>;
  /** Users who read the project's commit graph, told when any ref moves. */
  historyReaders: Set<string>;
  /** Where every ref was; unset until the first graph read. */
  graphRefs?: string;
  /** Native monitors keyed by checkout path (the project and each worktree). */
  monitors: Map<string, RepositoryWatch>;
  /** In-flight monitor opens per checkout so concurrent callers share one open. */
  pendingMonitors: Map<string, Promise<boolean>>;
  /** Set when `closeWatcher` tears down this watcher so late opens close cleanly. */
  closed: boolean;
  /** Debounce timer for batching rapid changes */
  debounceTimer: ReturnType<typeof setTimeout> | null;
  /** Project path (for resolving .git/) */
  projectPath: string;
  /** A refresh pass is computing fingerprints */
  refreshing: boolean;
  /** Another change arrived during the running refresh pass */
  refreshPending: boolean;
}

const projectWatchers = new Map<string, ProjectWatcher>();
/** In-flight project watcher opens so concurrent callers share one open. */
const pendingProjectWatchers = new Map<string, Promise<ProjectWatcher | undefined>>();

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

/** Checkouts whose monitor reported a failure, to log it once until it recovers. */
const degradedCheckouts = new Set<string>();

/** Projects reported as not followed, to log it once until one can be. */
const unwatchedProjects = new Set<string>();

/**
 * Start watching a project's git state for external changes.
 * If the project is already being watched, just registers the thread.
 */
export async function startWatching(
  projectId: string,
  projectPath: string,
  threadId: string,
  userId: string,
  worktreePath: string | null,
): Promise<void> {
  const existing = projectWatchers.get(projectId);
  const pw = existing ?? (await openWatcher(projectId, projectPath));
  if (!pw || pw.closed) return;
  // A run reads the thread's base branch again: it may have changed since the last one.
  await registerThread(projectId, pw, threadId, {
    userId,
    worktreePath,
    agent: true,
    baseBranch: undefined,
  });
  if (existing) {
    log.debug(
      `Git watcher: added thread ${threadId} to project ${projectId} (${pw.threads.size} threads)`,
      {
        namespace: 'git-watcher',
      },
    );
  }
}

/** Add a reason to follow a thread, keeping what is known of it on the same checkout. */
async function registerThread(
  projectId: string,
  pw: ProjectWatcher,
  threadId: string,
  meta: ThreadMeta,
): Promise<void> {
  const known = pw.threads.get(threadId);
  const moved = known !== undefined && known.worktreePath !== meta.worktreePath;
  pw.threads.set(threadId, {
    ...known,
    ...meta,
    fingerprint: moved ? undefined : known?.fingerprint,
  });
  if (moved) releaseCheckout(pw, checkoutOf(pw, known));
  if (meta.worktreePath) await watchCheckout(projectId, pw, meta.worktreePath);
}

const checkoutOf = (pw: ProjectWatcher, meta: ThreadMeta) => meta.worktreePath ?? pw.projectPath;

/**
 * Follow a thread open on a screen, agent or not: its git state and its files.
 * Idempotent, called at every renewal of the lease.
 */
export async function followOpenThread(checkout: OpenCheckout): Promise<FollowedCheckout> {
  const { projectId, projectPath, threadId, userId, worktreePath } = checkout;
  const pw = projectWatchers.get(projectId) ?? (await openWatcher(projectId, projectPath));
  if (!pw || pw.closed) return { followed: false, files: false };
  await registerThread(projectId, pw, threadId, { userId, worktreePath, open: true });
  void rememberGraphRefs(pw);
  const cwd = worktreePath ?? pw.projectPath;
  const files = await watchFilesOf(cwd, () => onFilesChange(projectId, cwd));
  return {
    followed: pw.monitors.has(cwd),
    files,
  };
}

/** The thread is on no screen any more; its agent may still keep it registered. */
export function unfollowOpenThread(projectId: string, threadId: string): void {
  dropReason(projectId, threadId, 'open');
}

/** An edit moves no ref, so the open threads on the checkout are told without comparing. */
function onFilesChange(projectId: string, checkout: string): void {
  const pw = projectWatchers.get(projectId);
  if (!pw) return;
  const open = [...pw.threads].filter(([, meta]) => meta.open && checkoutOf(pw, meta) === checkout);
  emitForThreads(projectId, pw, open, pw.threads.size);
}

/**
 * Follow the project's repository for its commit graph: `userId` is told when
 * any branch, tag or remote-tracking ref moves, whoever moved it. Idempotent;
 * call it when the graph is read, before reading it, so no commit falls between.
 * False when the repository cannot be followed: the graph's reader has to ask.
 */
export async function watchHistory(
  projectId: string,
  projectPath: string,
  userId: string,
): Promise<boolean> {
  const pw = projectWatchers.get(projectId) ?? (await openWatcher(projectId, projectPath));
  if (!pw || pw.closed) return false;
  pw.historyReaders.add(userId);
  await rememberGraphRefs(pw);
  return true;
}

/** Read what later changes of the refs are compared with, once. */
async function rememberGraphRefs(pw: ProjectWatcher): Promise<void> {
  if (pw.graphRefs !== undefined) return;
  const refs = await getGraphRefsFingerprint(pw.projectPath);
  if (refs.isOk()) pw.graphRefs ??= refs.value;
}

/**
 * Create a project's watcher; undefined when it has no `.git` or no native
 * monitor can follow it. Nothing is kept then, so the next caller tries again.
 */
async function openWatcher(
  projectId: string,
  projectPath: string,
): Promise<ProjectWatcher | undefined> {
  const existing = projectWatchers.get(projectId);
  if (existing) return existing;
  const inFlight = pendingProjectWatchers.get(projectId);
  if (inFlight) return inFlight;

  const task = (async (): Promise<ProjectWatcher | undefined> => {
    const pw: ProjectWatcher = {
      threads: new Map(),
      historyReaders: new Set(),
      monitors: new Map(),
      pendingMonitors: new Map(),
      closed: false,
      debounceTimer: null,
      projectPath,
      refreshing: false,
      refreshPending: false,
    };

    const gitDir = join(projectPath, '.git');
    if (!(await pathExists(gitDir))) {
      reportUnwatched(projectId, 'the project folder has no .git');
      return undefined;
    }

    if (!(await watchCheckout(projectId, pw, projectPath))) {
      reportUnwatched(projectId, 'no native monitor');
      return undefined;
    }

    unwatchedProjects.delete(projectId);
    projectWatchers.set(projectId, pw);
    log.info(`Git watcher: started for project ${projectId}`, { namespace: 'git-watcher' });
    return pw;
  })().finally(() => {
    if (pendingProjectWatchers.get(projectId) === task) pendingProjectWatchers.delete(projectId);
  });

  pendingProjectWatchers.set(projectId, task);
  return task;
}

/** Once per project: an open thread asks again at every renewal of its lease. */
function reportUnwatched(projectId: string, reason: string): void {
  if (unwatchedProjects.has(projectId)) return;
  unwatchedProjects.add(projectId);
  log.warn('Git watcher: outside git changes are not followed', {
    namespace: 'git-watcher',
    projectId,
    reason,
  });
}

/**
 * Start the native monitor of one checkout, once. False when there is none
 * (no native monitor, or a checkout it cannot open, such as a removed worktree).
 */
async function watchCheckout(
  projectId: string,
  pw: ProjectWatcher,
  checkout: string,
): Promise<boolean> {
  if (pw.monitors.has(checkout)) return true;
  const inFlight = pw.pendingMonitors.get(checkout);
  if (inFlight) return inFlight;

  const task = (async () => {
    const watch = await watchRepositoryAsync(checkout, (change) =>
      onCheckoutChange(projectId, checkout, change),
    );
    if (watch.isErr()) {
      log.debug(`Git watcher: no native monitor for ${checkout}: ${watch.error.message}`, {
        namespace: 'git-watcher',
      });
      return false;
    }
    const stillNeeded =
      !pw.closed &&
      (checkout === pw.projectPath ||
        [...pw.threads.values()].some((meta) => checkoutOf(pw, meta) === checkout));
    if (!stillNeeded || pw.monitors.has(checkout)) {
      watch.value.close();
      return pw.monitors.has(checkout);
    }
    pw.monitors.set(checkout, watch.value);
    return true;
  })().finally(() => {
    if (pw.pendingMonitors.get(checkout) === task) pw.pendingMonitors.delete(checkout);
  });

  pw.pendingMonitors.set(checkout, task);
  return task;
}

function onCheckoutChange(projectId: string, checkout: string, change: RepositoryChange): void {
  if (change.errors.length > 0 && !degradedCheckouts.has(checkout)) {
    degradedCheckouts.add(checkout);
    log.warn(`Git watcher: monitor of ${checkout} degraded, retrying`, {
      namespace: 'git-watcher',
      projectId,
      errors: change.errors,
    });
  } else if (change.errors.length === 0 && !change.recoveryPending) {
    degradedCheckouts.delete(checkout);
  }
  if (change.references || change.index || change.operations || change.layout) {
    onGitChange(projectId);
  }
}

/**
 * The thread's agent ended. The thread stays registered while it is open on a
 * screen; else, if it was the last one and nobody read the project's commit
 * graph, the project's monitors close.
 */
export function stopWatching(projectId: string, threadId: string): void {
  dropReason(projectId, threadId, 'agent');
}

/** The thread is deleted: nothing keeps it registered. */
export function forgetThread(projectId: string, threadId: string): void {
  const pw = projectWatchers.get(projectId);
  if (pw) removeThread(projectId, pw, threadId);
}

function dropReason(projectId: string, threadId: string, reason: 'agent' | 'open'): void {
  const pw = projectWatchers.get(projectId);
  const meta = pw?.threads.get(threadId);
  if (!pw || !meta) return;
  meta[reason] = false;
  if (!meta.agent && !meta.open) removeThread(projectId, pw, threadId);
  else releaseCheckout(pw, checkoutOf(pw, meta));
}

function removeThread(projectId: string, pw: ProjectWatcher, threadId: string): void {
  const meta = pw.threads.get(threadId);
  if (!meta) return;
  pw.threads.delete(threadId);
  log.debug(
    `Git watcher: removed thread ${threadId} from project ${projectId} (${pw.threads.size} remaining)`,
    {
      namespace: 'git-watcher',
    },
  );
  releaseCheckout(pw, checkoutOf(pw, meta));
  if (pw.threads.size === 0 && pw.historyReaders.size === 0) closeWatcher(projectId, pw);
}

/** Close the watches of a checkout that no thread needs; the project's own monitor stays. */
function releaseCheckout(pw: ProjectWatcher, checkout: string): void {
  const users = [...pw.threads.values()].filter((meta) => checkoutOf(pw, meta) === checkout);
  if (!users.some((meta) => meta.open)) unwatchFilesOf(checkout);
  if (users.length > 0 || checkout === pw.projectPath) return;
  pw.monitors.get(checkout)?.close();
  pw.monitors.delete(checkout);
  degradedCheckouts.delete(checkout);
}

/** Debounced handler for monitor events */
function onGitChange(projectId: string): void {
  const pw = projectWatchers.get(projectId);
  if (!pw) return;

  if (pw.debounceTimer) clearTimeout(pw.debounceTimer);

  pw.debounceTimer = setTimeout(() => {
    pw.debounceTimer = null;
    void refreshThreads(projectId, pw);
  }, DEBOUNCE_MS);
}

type ThreadEntry = [threadId: string, meta: ThreadMeta];

/**
 * Pick the threads whose fingerprint changed since the last pass and store the
 * new fingerprints. A thread whose fingerprint cannot be computed (`null`) is
 * always selected, so an error never hides a change.
 */
export async function selectChangedThreads(
  entries: ThreadEntry[],
  fingerprint: (threadId: string, meta: ThreadMeta) => Promise<string | null>,
): Promise<ThreadEntry[]> {
  const results = await Promise.all(
    entries.map(async ([threadId, meta]) => {
      const next = await fingerprint(threadId, meta);
      const changed = next === null || next !== meta.fingerprint;
      meta.fingerprint = next ?? undefined;
      return changed;
    }),
  );
  return entries.filter((_, i) => results[i]);
}

async function threadFingerprint(
  threadId: string,
  meta: ThreadMeta,
  projectPath: string,
): Promise<string | null> {
  if (meta.baseBranch === undefined) {
    try {
      const thread = await getServices().threads.getThread(threadId);
      meta.baseBranch = thread?.baseBranch ?? null;
    } catch {
      return null;
    }
  }
  return checkoutFingerprint(meta.worktreePath ?? projectPath, baseBranchRefs(meta.baseBranch));
}

/** The fingerprint of a checkout whose folder is gone: stable, so it is selected once. */
export const MISSING_CHECKOUT_FINGERPRINT = 'missing';

/**
 * The refs fingerprint of a checkout. A folder removed outside funny (a deleted
 * worktree) gets a fixed fingerprint instead of an error: an error is selected
 * on every pass, which refreshed a dead thread's git status on every change in
 * the project. If the folder comes back, its fingerprint changes again.
 */
export async function checkoutFingerprint(cwd: string, refs: string[]): Promise<string | null> {
  if (!(await pathExists(cwd))) return MISSING_CHECKOUT_FINGERPRINT;
  const result = await getRefFingerprint(cwd, refs);
  return result.isOk() ? result.value : null;
}

/** The users who see something of the project that any of its refs can change. */
function historyAudience(pw: ProjectWatcher): Set<string> {
  const audience = new Set(pw.historyReaders);
  for (const meta of pw.threads.values()) if (meta.open) audience.add(meta.userId);
  return audience;
}

/**
 * Tell them when any ref of the repository moved, naming the branches when only
 * the threads on them (or based on them) can be affected. Their thread list reads the
 * project's status again, so the cached one goes first.
 */
async function notifyHistoryReaders(projectId: string, pw: ProjectWatcher): Promise<void> {
  const audience = historyAudience(pw);
  if (audience.size === 0) return;
  const refs = await getGraphRefsFingerprint(pw.projectPath);
  // A failed read says nothing about the refs: the next change compares again.
  if (refs.isErr() || refs.value === pw.graphRefs) return;
  const moved = movedBranches(pw.graphRefs, refs.value);
  pw.graphRefs = refs.value;
  gitStatusCache.delete(projectId);
  for (const userId of audience) {
    wsBroker.emitToUser(userId, {
      type: 'git:refs-updated',
      threadId: '',
      data: {
        projectId,
        changed: ['history'],
        ...(moved && { movedBranches: moved.branches, movedWorktrees: moved.worktrees }),
      },
    });
  }
}

/** Serialized refresh: changes arriving mid-pass trigger one more pass. */
async function refreshThreads(projectId: string, pw: ProjectWatcher): Promise<void> {
  if (pw.refreshing) {
    pw.refreshPending = true;
    return;
  }
  pw.refreshing = true;
  try {
    do {
      pw.refreshPending = false;
      await notifyHistoryReaders(projectId, pw);
      const entries = Array.from(pw.threads.entries());
      const changed = await selectChangedThreads(entries, (id, meta) =>
        threadFingerprint(id, meta, pw.projectPath),
      );
      if (projectWatchers.get(projectId) !== pw) return;
      emitForThreads(projectId, pw, changed, entries.length);
    } while (pw.refreshPending);
  } catch (err) {
    log.warn(`Git watcher: refresh failed for project ${projectId}`, {
      namespace: 'git-watcher',
      error: err,
    });
  } finally {
    pw.refreshing = false;
  }
}

/**
 * Emit `git:changed` for the given threads of this project watcher.
 * Staggers emissions in batches to avoid a thundering herd when projects
 * have hundreds of threads — each batch is offset by STAGGER_MS so the
 * downstream per-thread debounce timers don't all fire simultaneously.
 */
const BATCH_SIZE = 10;
const STAGGER_MS = 100;

function emitForThreads(
  projectId: string,
  pw: ProjectWatcher,
  entries: ThreadEntry[],
  registered: number,
): void {
  if (entries.length === 0) return;

  for (let i = 0; i < entries.length; i += BATCH_SIZE) {
    const batch = entries.slice(i, i + BATCH_SIZE);
    const delay = (i / BATCH_SIZE) * STAGGER_MS;

    if (delay === 0) {
      // First batch — emit immediately
      for (const [threadId, meta] of batch) {
        threadEventBus.emit('git:changed', {
          threadId,
          projectId,
          userId: meta.userId,
          worktreePath: meta.worktreePath,
          cwd: meta.worktreePath ?? pw.projectPath,
          toolName: 'external',
        });
      }
    } else {
      // Subsequent batches — stagger
      setTimeout(() => {
        // Guard: project may have been unwatched while stagger timers were pending
        if (!projectWatchers.has(projectId)) return;
        for (const [threadId, meta] of batch) {
          threadEventBus.emit('git:changed', {
            threadId,
            projectId,
            userId: meta.userId,
            worktreePath: meta.worktreePath,
            cwd: meta.worktreePath ?? pw.projectPath,
            toolName: 'external',
          });
        }
      }, delay);
    }
  }

  log.debug(
    `Git watcher: emitted git:changed for ${entries.length}/${registered} thread(s) in project ${projectId} (${Math.ceil(entries.length / BATCH_SIZE)} batches)`,
    { namespace: 'git-watcher' },
  );
}

/** Close all watchers for a project and clean up */
function closeWatcher(projectId: string, pw: ProjectWatcher): void {
  pw.closed = true;
  if (pw.debounceTimer) {
    clearTimeout(pw.debounceTimer);
    pw.debounceTimer = null;
  }
  for (const [checkout, monitor] of pw.monitors) {
    monitor.close();
    unwatchFilesOf(checkout);
    degradedCheckouts.delete(checkout);
  }
  pw.monitors.clear();
  projectWatchers.delete(projectId);
  log.info(`Git watcher: stopped for project ${projectId}`, { namespace: 'git-watcher' });
}

/** Close all watchers — called during shutdown */
function closeAllWatchers(): void {
  for (const [projectId, pw] of projectWatchers) {
    closeWatcher(projectId, pw);
  }
}

/**
 * Re-register existing active threads with the git watcher on server startup.
 * After a restart, the in-memory projectWatchers map is empty so external git
 * changes would go unnoticed for all pre-existing threads.
 *
 * Only threads with an active status (running/waiting/pending) are registered —
 * completed/idle threads don't need real-time git status updates. This avoids
 * a thundering-herd problem when projects accumulate hundreds of threads.
 * Threads are re-registered when an agent starts via the agent:started handler.
 */
const ACTIVE_STATUSES = new Set(['running', 'waiting', 'pending']);

/** Project thread lists asked for at the same time, just after the runner connects. */
const REHYDRATE_CONCURRENCY = 4;

/**
 * Each project stands alone: the threads of one are watched even when another
 * one's list fails. Then it rejects, once every project was tried; call it again
 * with the same `done` to ask only for the projects that failed.
 */
export async function rehydrateWatchers(
  done: Set<string> = new Set(),
  signal?: AbortSignal,
): Promise<void> {
  const projects = await getServices().projects.listProjects('');
  const { remoteListProjectThreads } = await import('./remote-project-identity-client.js');
  const limit = createConcurrencyLimiter(REHYDRATE_CONCURRENCY);
  const failures: string[] = [];
  let total = 0;

  await Promise.all(
    projects
      .filter((project) => !done.has(project.id))
      .map(async (project) => {
        try {
          const threads = await limit(async () =>
            signal?.aborted ? [] : remoteListProjectThreads(project.id),
          );
          if (signal?.aborted) return;
          // Only watch threads that have an active agent run
          const active = threads.filter((thread) => ACTIVE_STATUSES.has(thread.status ?? ''));
          await Promise.all(
            active.map((thread) =>
              startWatching(
                project.id,
                project.path,
                thread.id,
                thread.userId,
                thread.worktreePath ?? null,
              ),
            ),
          );
          done.add(project.id);
          total += active.length;
        } catch (error) {
          failures.push(`${project.id}: ${errorMessage(error)}`);
        }
      }),
  );

  if (total > 0) {
    log.info(`Git watcher: rehydrated ${total} thread(s) across ${projects.length} project(s)`, {
      namespace: 'git-watcher',
    });
  }
  if (failures.length > 0) {
    throw new Error(
      `Could not watch the threads of ${failures.length} project(s): ${failures.join('; ')}`,
    );
  }
}

// Register shutdown cleanup
shutdownManager.register('git-watcher-service', () => closeAllWatchers(), ShutdownPhase.SERVICES);

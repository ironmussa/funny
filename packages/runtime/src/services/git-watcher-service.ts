/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: infrastructure
 * @domain emits: git:changed, git:refs-updated
 *
 * Watches each checkout's git state (HEAD, refs, packed refs, index) for
 * external changes, with gitoxide's repository monitor (one per checkout: the
 * project and every watched worktree), else with fs.watch on `.git/`.
 * Per-project lifecycle: starts with the project's first registered thread or
 * the first read of its commit graph (`watchHistory`), and ends when it has
 * neither; a graph once read keeps it until the runner stops, so the graph
 * follows a commit made anywhere, with no agent running.
 *
 * On a change it does two things. For the commit graph, it compares every ref
 * of the repository and tells the users who read it (`git:refs-updated`,
 * `history`). For the threads' git status, it emits `git:changed`
 * on the ThreadEventBus only for the threads whose git state moved, compared
 * with a gitoxide ref fingerprint (HEAD, upstream, base branch, index). A
 * commit in one worktree therefore no longer recomputes the status of every
 * thread in the project. Without native git, every registered thread is
 * notified as before.
 */

import { watch, type FSWatcher } from 'fs';
import { existsSync } from 'fs';
import { join } from 'path';

import {
  baseBranchRefs,
  getGraphRefsFingerprint,
  getNativeGit,
  getRefFingerprint,
  watchRepository,
  type RepositoryChange,
  type RepositoryWatch,
} from '@funny/core/git';

import { log } from '../lib/logger.js';
import { getServices } from './service-registry.js';
import { shutdownManager, ShutdownPhase } from './shutdown-manager.js';
import { threadEventBus } from './thread-event-bus.js';
import { wsBroker } from './ws-broker.js';

const DEBOUNCE_MS = 300;

interface ThreadMeta {
  userId: string;
  worktreePath: string | null;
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
  /** Last fingerprint of every ref; unset until the first graph read. */
  graphRefs?: string;
  /** Native monitors keyed by checkout path (the project and each worktree). */
  monitors: Map<string, RepositoryWatch>;
  /** fs.watch fallback on the project's `.git/`, when the native monitor is unavailable. */
  watchers: FSWatcher[];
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

/** Checkouts whose monitor reported a failure, to log it once until it recovers. */
const degradedCheckouts = new Set<string>();

/**
 * Start watching a project's git state for external changes.
 * If the project is already being watched, just registers the thread.
 */
export function startWatching(
  projectId: string,
  projectPath: string,
  threadId: string,
  userId: string,
  worktreePath: string | null,
): void {
  const existing = projectWatchers.get(projectId);
  const pw = existing ?? openWatcher(projectId, projectPath);
  if (!pw) return;
  pw.threads.set(threadId, { userId, worktreePath });
  if (pw.monitors.size > 0 && worktreePath) watchCheckout(projectId, pw, worktreePath);
  if (existing) {
    log.debug(
      `Git watcher: added thread ${threadId} to project ${projectId} (${pw.threads.size} threads)`,
      {
        namespace: 'git-watcher',
      },
    );
  }
}

/**
 * Follow the project's repository for its commit graph: `userId` is told when
 * any branch, tag or remote-tracking ref moves, whoever moved it. Idempotent;
 * call it when the graph is read, before reading it, so no commit falls between.
 */
export async function watchHistory(
  projectId: string,
  projectPath: string,
  userId: string,
): Promise<void> {
  const pw = projectWatchers.get(projectId) ?? openWatcher(projectId, projectPath);
  if (!pw || pw.historyReaders.has(userId)) return;
  pw.historyReaders.add(userId);
  if (pw.graphRefs !== undefined) return;
  const refs = await getGraphRefsFingerprint(pw.projectPath);
  if (refs.isOk()) pw.graphRefs ??= refs.value;
}

/** Create a project's watchers; undefined when it has no `.git`. */
function openWatcher(projectId: string, projectPath: string): ProjectWatcher | undefined {
  const pw: ProjectWatcher = {
    threads: new Map(),
    historyReaders: new Set(),
    monitors: new Map(),
    watchers: [],
    debounceTimer: null,
    projectPath,
    refreshing: false,
    refreshPending: false,
  };

  const gitDir = join(projectPath, '.git');
  if (!existsSync(gitDir)) {
    log.warn(`Git watcher: .git directory not found at ${gitDir}, skipping`, {
      namespace: 'git-watcher',
    });
    return undefined;
  }

  projectWatchers.set(projectId, pw);
  if (watchCheckout(projectId, pw, projectPath)) {
    log.info(`Git watcher: started for project ${projectId} (gitoxide monitor)`, {
      namespace: 'git-watcher',
    });
    return pw;
  }

  watchGitDirWithFs(projectId, pw, gitDir);
  log.info(`Git watcher: started for project ${projectId} (${pw.watchers.length} targets)`, {
    namespace: 'git-watcher',
  });
  return pw;
}

/**
 * Start the native monitor of one checkout, once. False when there is none
 * (no native monitor, or a checkout it cannot open, such as a removed worktree).
 */
function watchCheckout(projectId: string, pw: ProjectWatcher, checkout: string): boolean {
  if (pw.monitors.has(checkout)) return true;
  const watch = watchRepository(checkout, (change) =>
    onCheckoutChange(projectId, checkout, change),
  );
  if (watch.isErr()) {
    log.debug(`Git watcher: no native monitor for ${checkout}: ${watch.error.message}`, {
      namespace: 'git-watcher',
    });
    return false;
  }
  pw.monitors.set(checkout, watch.value);
  return true;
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

/** The files directly under `.git/` whose change moves a thread's git status. */
const GIT_DIR_FILES = new Set(['index', 'HEAD', 'FETCH_HEAD', 'packed-refs']);

/**
 * Fallback without the native monitor. Directories are watched, never the
 * files themselves: git replaces `index` and `HEAD` by renaming a lock file
 * over them, and on Linux a watch on the file stops at the first replacement.
 */
function watchGitDirWithFs(projectId: string, pw: ProjectWatcher, gitDir: string): void {
  const onChange = () => onGitChange(projectId);
  const targets = [
    {
      path: gitDir,
      recursive: false,
      relevant: (file: string) => GIT_DIR_FILES.has(file),
    },
    { path: join(gitDir, 'refs'), recursive: true, relevant: () => true },
    // Each linked worktree's own HEAD and index: worktrees/<name>/{HEAD,index}.
    {
      path: join(gitDir, 'worktrees'),
      recursive: true,
      relevant: (file: string) => /(^|[\\/])(HEAD|index)$/.test(file),
    },
  ];

  for (const target of targets) {
    if (!existsSync(target.path)) continue;
    try {
      const w = watch(target.path, { recursive: target.recursive }, (_event, file) => {
        if (file === null || target.relevant(String(file))) onChange();
      });
      pw.watchers.push(w);
    } catch (err) {
      log.warn(`Git watcher: failed to watch ${target.path} for project ${projectId}`, {
        namespace: 'git-watcher',
        error: err,
      });
    }
  }
}

/**
 * Stop watching for a specific thread. If it's the last thread and nobody
 * read the project's commit graph, closes all watchers for the project.
 */
export function stopWatching(projectId: string, threadId: string): void {
  const pw = projectWatchers.get(projectId);
  if (!pw) return;

  const worktreePath = pw.threads.get(threadId)?.worktreePath;
  pw.threads.delete(threadId);
  log.debug(
    `Git watcher: removed thread ${threadId} from project ${projectId} (${pw.threads.size} remaining)`,
    {
      namespace: 'git-watcher',
    },
  );

  if (pw.threads.size === 0 && pw.historyReaders.size === 0) {
    closeWatcher(projectId, pw);
    return;
  }
  const stillUsed = [...pw.threads.values()].some((meta) => meta.worktreePath === worktreePath);
  if (worktreePath && worktreePath !== pw.projectPath && !stillUsed) {
    pw.monitors.get(worktreePath)?.close();
    pw.monitors.delete(worktreePath);
    degradedCheckouts.delete(worktreePath);
  }
}

/** Debounced handler for monitor and fs.watch events */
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
  if (!existsSync(cwd)) return MISSING_CHECKOUT_FINGERPRINT;
  const result = await getRefFingerprint(cwd, refs);
  return result.isOk() ? result.value : null;
}

/** Tell the readers of the commit graph when any ref of the repository moved. */
async function notifyHistoryReaders(projectId: string, pw: ProjectWatcher): Promise<void> {
  if (pw.historyReaders.size === 0) return;
  const refs = await getGraphRefsFingerprint(pw.projectPath);
  // A failed read says nothing about the refs: the next change compares again.
  if (refs.isErr() || refs.value === pw.graphRefs) return;
  pw.graphRefs = refs.value;
  for (const userId of pw.historyReaders) {
    wsBroker.emitToUser(userId, {
      type: 'git:refs-updated',
      threadId: '',
      data: { projectId, changed: ['history'] },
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
      const changed = getNativeGit()
        ? await selectChangedThreads(entries, (id, meta) =>
            threadFingerprint(id, meta, pw.projectPath),
          )
        : entries;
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
  if (pw.debounceTimer) {
    clearTimeout(pw.debounceTimer);
    pw.debounceTimer = null;
  }
  for (const w of pw.watchers) {
    try {
      w.close();
    } catch {
      // Ignore errors when closing watchers
    }
  }
  pw.watchers = [];
  for (const [checkout, monitor] of pw.monitors) {
    monitor.close();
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

export async function rehydrateWatchers(): Promise<void> {
  const projects = await getServices().projects.listProjects('');
  const { remoteListProjectThreads } = await import('./remote-project-identity-client.js');

  // Fetch threads for all projects in parallel
  const projectThreads = await Promise.all(
    projects.map(async (project) => {
      const threads = await remoteListProjectThreads(project.id);
      return { project, threads };
    }),
  );

  let total = 0;
  for (const { project, threads } of projectThreads) {
    for (const thread of threads) {
      // Only watch threads that have an active agent run
      if (!ACTIVE_STATUSES.has(thread.status ?? '')) continue;
      startWatching(
        project.id,
        project.path,
        thread.id,
        thread.userId,
        thread.worktreePath ?? null,
      );
      total++;
    }
  }

  if (total > 0) {
    log.info(`Git watcher: rehydrated ${total} thread(s) across ${projects.length} project(s)`, {
      namespace: 'git-watcher',
    });
  }
}

// Register shutdown cleanup
shutdownManager.register('git-watcher-service', () => closeAllWatchers(), ShutdownPhase.SERVICES);

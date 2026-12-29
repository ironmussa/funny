/**
 * Runner resolver for the central server.
 * Given an incoming HTTP request, determines which runner should handle it.
 *
 * STRICT ISOLATION: Every request is routed exclusively to the requesting
 * user's runner. No cross-user fallbacks. If the user has no runner
 * reachable, return null → 502. The user id is REQUIRED: there is no
 * resolution path for a request without an authenticated user. The
 * unauthenticated MCP OAuth callback is routed by its server-signed `state`
 * to the one runner that started the flow (see `services/runner-access`).
 *
 * PROJECT ISOLATION (project-runner-binding, see runner-scope.ts):
 *   - A project routes ONLY to its runner. If it is offline → null, never a
 *     fallback.
 *   - A project with none stored, a collaborator's request and projectless work
 *     (scratch threads, browse, settings, system) route ONLY to the user's
 *     default runner, with the same rule.
 *
 * A runner is considered reachable only while it has an active gRPC session.
 */

import { eq } from 'drizzle-orm';

import { db } from '../db/index.js';
import { threads } from '../db/schema.js';
import { log } from '../lib/logger.js';
import type { RunnerPresencePort } from './runner-ports.js';
import {
  canRunnerAccessProject,
  canRunnerServeProjectless,
  currentRunnerPolicyVersion,
  onRunnerScopeChange,
  runnerIdFor,
  sandboxRunnerIdForThread,
  syncRunnerPolicyVersion,
  unavailableRunnerReason,
} from './runner-scope.js';

export interface ResolvedRunner {
  runnerId: string;
}

/** Why a request could not be routed (drives the 502 message). */
export type RunnerResolutionFailure =
  | 'project-runner-offline'
  | 'general-runner-offline'
  | 'runner-not-chosen'
  | 'thread-sandbox-unavailable';

type CachedThreadRunner = ResolvedRunner & {
  threadId: string;
  userId: string;
  /** Runner policy version the route was resolved at (see runner-scope.ts). */
  policyVersion: number;
};

// In-memory cache scoped by userId + threadId. A thread id alone is not a
// sufficient authorization boundary because cache hits bypass DB ownership
// checks for speed.
const threadRunnerCache = new Map<string, CachedThreadRunner>();
/** Routes `threadRunnerCache` keeps at most; full, it starts over (like data-scope's). */
const THREAD_RUNNER_CACHE_MAX = 5_000;

/** Remember a certified route; a miss only costs one DB round trip, so a full cache is dropped. */
function rememberThreadRunner(entry: CachedThreadRunner): void {
  const key = threadCacheKey(entry.userId, entry.threadId);
  if (!threadRunnerCache.has(key) && threadRunnerCache.size >= THREAD_RUNNER_CACHE_MAX) {
    threadRunnerCache.clear();
  }
  threadRunnerCache.set(key, entry);
}

// Any change to runner roles / project pins / grants can invalidate a cached
// route — drop them all (cheap: the cache only saves one DB round-trip). Entries
// are also tagged with the policy version read before the route was resolved, so
// a change made on another server instance invalidates them on the next sync, and
// one made here while a route was being resolved refuses that route (#679).
onRunnerScopeChange(() => threadRunnerCache.clear());

function threadCacheKey(userId: string, threadId: string): string {
  return `${userId}:${threadId}`;
}

async function isReachable(
  presence: RunnerPresencePort | undefined,
  runnerId: string,
): Promise<boolean> {
  return presence ? await presence.isAvailable(runnerId) : false;
}

/**
 * Where a request points: a thread bound to its own sandbox runner, a project,
 * or projectless work. A sandbox thread whose runner never registered (its
 * setup failed) has `runnerId: null`: nothing may serve it.
 */
export type RouteTarget =
  | { kind: 'thread-sandbox'; threadId: string; runnerId: string | null }
  | { kind: 'project'; projectId: string }
  | { kind: 'projectless' };

/**
 * The route target of a proxied request, as `resolveRunnerDetailed` sees it.
 * Exported so `services/runner-access` can certify a resolved runner against
 * the same target the resolver used.
 */
export function resolveRouteTarget(
  path: string,
  query: Record<string, string>,
): Promise<RouteTarget> {
  return resolveTarget(path, query);
}

async function resolveTarget(path: string, query: Record<string, string>): Promise<RouteTarget> {
  const projectId = extractProjectId(path, query);
  const threadId = extractThreadId(path, query);
  // A sandbox thread is served by its sandbox runner only (thread-sandboxes).
  if (threadId) return targetForThread(threadId, projectId, !isThreadRoute(path));
  if (projectId) return { kind: 'project', projectId };
  return { kind: 'projectless' };
}

type ThreadRow = { projectId: string | null; runtime: string | null };

async function threadRow(threadId: string): Promise<ThreadRow | undefined> {
  const [row] = await db
    .select({ projectId: threads.projectId, runtime: threads.runtime })
    .from(threads)
    .where(eq(threads.id, threadId));
  return row;
}

/**
 * A context thread (from the client's thread context, not the route) only
 * steers requests about its own project, or no project: a request naming
 * another project goes to that project. Returns that other project, if any.
 */
async function otherProjectOfContext(
  threadId: string,
  projectId: string | null,
  contextOnly: boolean,
): Promise<string | null> {
  if (!contextOnly || !projectId) return null;
  return (await threadRow(threadId))?.projectId === projectId ? null : projectId;
}

/** A thread with no sandbox runner bound: its project, or nothing for a sandbox thread. */
function targetWithoutSandboxRunner(
  threadId: string,
  projectId: string | null,
  row: ThreadRow | undefined,
): RouteTarget {
  // Without its runner a sandbox thread has nowhere to go: never the
  // project's runner, whose checkout is not the thread's.
  if (row?.runtime === 'sandbox') return { kind: 'thread-sandbox', threadId, runnerId: null };
  // The stored project: the one a request names must not move a thread to another runner.
  const owningProject = row ? row.projectId : projectId;
  return owningProject ? { kind: 'project', projectId: owningProject } : { kind: 'projectless' };
}

async function targetForThread(
  threadId: string,
  projectId: string | null,
  contextOnly: boolean,
): Promise<RouteTarget> {
  const otherProject = await otherProjectOfContext(threadId, projectId, contextOnly);
  if (otherProject) return { kind: 'project', projectId: otherProject };
  const runnerId = await sandboxRunnerIdForThread(threadId);
  if (runnerId) return { kind: 'thread-sandbox', threadId, runnerId };
  return targetWithoutSandboxRunner(threadId, projectId, await threadRow(threadId));
}

/**
 * Resolve which runner should handle a request.
 * Returns the runner identity or null if no runner is reachable for this user.
 */
export async function resolveRunner(
  path: string,
  query: Record<string, string>,
  userId: string,
  presence?: RunnerPresencePort,
): Promise<ResolvedRunner | null> {
  const resolved = await resolveRunnerDetailed(path, query, userId, presence);
  return resolved.ok ? { runnerId: resolved.runnerId } : null;
}

type ResolveRunnerResult =
  | { ok: true; runnerId: string }
  | { ok: false; reason: RunnerResolutionFailure; projectId?: string };

/** Cached runner of a thread if still reachable; an unreachable entry is dropped. */
async function cachedThreadRunner(
  userId: string,
  threadId: string | null | undefined,
  presence: RunnerPresencePort | undefined,
): Promise<string | null> {
  if (!threadId) return null;
  const cached = threadRunnerCache.get(threadCacheKey(userId, threadId));
  if (!cached) return null;
  if (cached.policyVersion !== currentRunnerPolicyVersion()) {
    threadRunnerCache.delete(threadCacheKey(userId, threadId));
    return null;
  }
  if (await isReachable(presence, cached.runnerId)) return cached.runnerId;
  threadRunnerCache.delete(threadCacheKey(userId, threadId));
  return null;
}

/** Whether the runner is reachable and may serve the project (null = projectless work). */
async function canServeNow(
  runnerId: string,
  projectId: string | null,
  presence: RunnerPresencePort | undefined,
): Promise<boolean> {
  if (!(await isReachable(presence, runnerId))) return false;
  return projectId
    ? canRunnerAccessProject(runnerId, projectId)
    : canRunnerServeProjectless(runnerId);
}

export async function resolveRunnerDetailed(
  path: string,
  query: Record<string, string>,
  userId: string,
  presence?: RunnerPresencePort,
): Promise<ResolveRunnerResult> {
  const policyVersion = await syncRunnerPolicyVersion();
  const target = await resolveTarget(path, query);
  // The thread the request runs for, once the target confirmed it (a context
  // thread naming another project does not).
  const threadId =
    target.kind === 'thread-sandbox' || isThreadRoute(path) ? extractThreadId(path, query) : null;

  // Thread cache (entries are dropped on any scope change; verify reachability)
  const cachedRunnerId = await cachedThreadRunner(userId, threadId, presence);
  if (cachedRunnerId !== null) return { ok: true, runnerId: cachedRunnerId };

  const remember = (runnerId: string) => {
    if (threadId) {
      rememberThreadRunner({ runnerId, threadId, userId, policyVersion });
    }
    return { ok: true as const, runnerId };
  };

  // Sandbox thread: its sandbox runner or nothing — the caller wakes it up.
  if (target.kind === 'thread-sandbox') {
    if (target.runnerId && (await isReachable(presence, target.runnerId))) {
      return remember(target.runnerId);
    }
    log.warn('Thread sandbox runner unavailable — not falling back', {
      namespace: 'proxy',
      userId,
      threadId: target.threadId,
      runnerId: target.runnerId,
      path,
    });
    return { ok: false, reason: 'thread-sandbox-unavailable' };
  }

  // The one runner that may serve the target, or nothing.
  const projectId = target.kind === 'project' ? target.projectId : null;
  const runnerId = await runnerIdFor(userId, projectId);
  if (runnerId && (await canServeNow(runnerId, projectId, presence))) return remember(runnerId);

  const reason = await unavailableRunnerReason(userId, projectId);
  log.warn('No runner for the request — not falling back', {
    namespace: 'proxy',
    requestUserId: userId,
    threadId: threadId ?? 'none',
    projectId: projectId ?? 'none',
    runnerId: runnerId ?? 'none',
    reason,
    path,
  });
  return { ok: false, reason, projectId: projectId ?? undefined };
}

/**
 * Explain why `resolveRunner` returned null for a request (failure path only):
 * a project whose runner is offline, or that has none, gets its own actionable message.
 */
export async function explainUnresolved(
  path: string,
  query: Record<string, string>,
  userId: string,
): Promise<RunnerResolutionFailure> {
  const target = await resolveTarget(path, query);
  if (target.kind === 'thread-sandbox') return 'thread-sandbox-unavailable';
  return unavailableRunnerReason(userId, target.kind === 'project' ? target.projectId : null);
}

/** The 502 body of a routing failure: a message for the user and the failure's code. */
interface ResolutionFailureBody {
  error: string;
  code: RunnerResolutionFailure;
}

/** User-facing 502 message for a routing failure. */
export function describeResolutionFailure(reason: RunnerResolutionFailure): ResolutionFailureBody {
  switch (reason) {
    case 'project-runner-offline':
      return {
        error:
          "This project's runner is offline. Start it, or choose another one in Project settings > Runner.",
        code: reason,
      };
    case 'thread-sandbox-unavailable':
      return {
        error: "This thread's sandbox is not running. Resume it to continue.",
        code: reason,
      };
    case 'runner-not-chosen':
      return {
        error: 'No runner is chosen. Choose one in Project settings > Runner.',
        code: reason,
      };
    case 'general-runner-offline':
      return {
        error: 'No runner connected. Check that your default runner is online.',
        code: reason,
      };
  }
}

/**
 * Cache a thread → runner mapping (called when threads are created or forked).
 *
 * `policyVersion` is the one `syncRunnerPolicyVersion` returned before the
 * runner was selected and certified, never the current one: the runner's
 * answer is awaited in between, and a policy changed meanwhile must leave this
 * route out of date (#678).
 */
export function cacheThreadRunner(
  threadId: string,
  userId: string,
  runnerId: string,
  policyVersion: number,
): void {
  rememberThreadRunner({ threadId, userId, runnerId, policyVersion });
}

/**
 * Remove a thread from the cache (called when threads are deleted).
 */
export function uncacheThread(threadId: string): void {
  for (const [key, resolved] of threadRunnerCache) {
    if (resolved.threadId === threadId) {
      threadRunnerCache.delete(key);
    }
  }
}

/**
 * Evict all cache entries for a specific runner (called when runner disconnects).
 */
export function evictRunnerFromCache(runnerId: string): void {
  for (const [key, resolved] of threadRunnerCache) {
    if (resolved.runnerId === runnerId) {
      threadRunnerCache.delete(key);
    }
  }
}

// ── Internal helpers ──────────────────────────────────────

function extractProjectId(path: string, query: Record<string, string>): string | null {
  const gitProjectMatch = path.match(/\/api\/git\/project\/([^/]+)/);
  if (gitProjectMatch) return gitProjectMatch[1];

  const projectMatch = path.match(/\/api\/projects\/([^/]+)/);
  if (projectMatch) return projectMatch[1];

  const testsMatch = path.match(/\/api\/tests\/([^/]+)/);
  if (testsMatch) return testsMatch[1];

  if (query.projectId) return query.projectId;

  return null;
}

/**
 * The thread a request is made for: from a thread route (`/api/threads/:id`,
 * `/api/git/:threadId`) or, for any other route, from `?threadId=` (the
 * client's thread context, see `THREAD_CONTEXT_HEADER`). A thread decides
 * where the request runs — a sandbox thread on its own runner only.
 */
export function extractThreadId(path: string, query: Record<string, string> = {}): string | null {
  return threadIdFromRoute(path) ?? (query.threadId || null);
}

function threadIdFromRoute(path: string): string | null {
  const threadMatch = path.match(/\/api\/threads\/([^/?]+)/);
  if (threadMatch) return threadMatch[1];

  const gitMatch = path.match(/\/api\/git\/([^/]+)/);
  if (gitMatch && gitMatch[1] !== 'project' && gitMatch[1] !== 'status') {
    return gitMatch[1];
  }

  return null;
}

function isThreadRoute(path: string): boolean {
  return threadIdFromRoute(path) !== null;
}

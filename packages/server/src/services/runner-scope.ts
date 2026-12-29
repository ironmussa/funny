/**
 * @domain subdomain: Team Collaboration
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 *
 * Runner scope (project-runner-binding): the single source of truth for WHICH
 * runner may serve WHICH project.
 *
 *   - A user registers as many runners as they want, and each of their projects
 *     runs on exactly ONE of them (`project_runner_settings.dedicated_runner_id`).
 *     When it is offline nothing takes its place.
 *   - One runner is the user's default (`user_profiles.general_runner_id`): it
 *     does the projectless work and is given to a new project. The only runner
 *     of a user is their default without being chosen (`defaultRunnerOf`); with
 *     several and none chosen the server does not guess, and asks.
 *   - A project with no runner stored is served by the default one. A project
 *     whose runner was removed is served by nobody until its owner chooses.
 *   - A collaborator works on their own default runner, from their checkout.
 *   - The `dedicated` role is from before a project had one runner: such a
 *     runner serves its projects and is the default only when chosen as such.
 *   - A `sandbox` runner (change thread-sandboxes) is bound to exactly one thread
 *     and serves nothing else: no project-level work, no projectless work, and
 *     no other thread — not even through an explicit grant. Requests for that
 *     thread go ONLY to it (`sandboxRunnerIdForThread`).
 *   - `runner_project_assignments` stays a LOCATION record (where the project
 *     lives on a runner's disk). Runners write it themselves, so it is never an
 *     authorization source.
 *
 * Every routing / data-channel / push decision about runner↔project access MUST
 * go through `canRunnerAccessProject` / `canRunnerServeProjectless` — never
 * re-derive the rule at a call site.
 */

import { errorMessage } from '@funny/shared/errors';
import { and, eq, isNull, ne, or, sql } from 'drizzle-orm';
import { nanoid } from 'nanoid';

import { db } from '../db/index.js';
import {
  projectRunnerSettings,
  projects,
  runnerPolicyVersion,
  runners,
  user,
  userProfiles,
} from '../db/schema.js';
import { decrypt, encrypt } from '../lib/crypto.js';
import { log } from '../lib/logger.js';
import { isBanActive, type BanColumns } from './account-state.js';

export type RunnerRole = 'general' | 'dedicated' | 'sandbox';

export interface RunnerScopeRecord {
  id: string;
  userId: string | null;
  role: RunnerRole;
  /** Bound thread for a `sandbox` runner, otherwise null. */
  threadId?: string | null;
  /** It is its owner's default runner. */
  isDefault?: boolean;
}

export interface ProjectRunnerPolicy {
  projectId: string;
  ownerId: string;
  /** The project's runner; null = its owner's default one. */
  dedicatedRunnerId: string | null;
}

// ── Pure rule ──────────────────────────────────────────────

/**
 * The access rule, free of I/O so it can be unit-tested exhaustively.
 *
 * Ownership/membership (does this runner's USER may touch the project?) is
 * checked separately by the callers; this only answers the runner-level
 * question.
 */
export function evaluateRunnerAccess(
  runner: RunnerScopeRecord,
  policy: ProjectRunnerPolicy,
): boolean {
  if (runner.role === 'sandbox') return false;
  // A collaborator works from their own checkout, whatever the owner chose.
  const chosen = runner.userId === policy.ownerId ? policy.dedicatedRunnerId : null;
  return chosen ? chosen === runner.id : runner.isDefault === true;
}

// ── Cache ──────────────────────────────────────────────────
//
// Routing-policy caches are only valid at the policy version they were read
// at. Every scope change bumps `runner_policy_version` in the DB; every read
// first syncs that version (one primary-key lookup, shared by the reads within
// `versionSyncWindowMs`) and ignores entries from an older one. So a
// revocation made on any server instance applies to every instance within
// that window — not after the TTL. The TTL stays as a backstop.
//
// A bump can fail, and then the version alone cannot tell a read that started
// before the change from one that started after it. So every change made on
// THIS instance also advances `localEpoch`, and an entry is tagged with the
// SUM of the two as they were when its read started (`syncRunnerPolicyVersion`).
// Both only grow, so an equal sum means that neither moved since (#679).

const CACHE_TTL_MS = 30_000;

interface CacheEntry<T> {
  value: T;
  at: number;
  /** What `syncRunnerPolicyVersion` answered before `value` was read. */
  version: number;
}

interface CachedRunner {
  record: RunnerScopeRecord;
  ownerBan: BanColumns;
}

const runnerCache = new Map<string, CacheEntry<CachedRunner | null>>();
const policyCache = new Map<string, CacheEntry<ProjectRunnerPolicy | null>>();
const sandboxByThreadCache = new Map<string, CacheEntry<string | null>>();
/** Threads `sandboxByThreadCache` keeps at most; full, it starts over (like data-scope's). */
const SANDBOX_BY_THREAD_CACHE_MAX = 5_000;
/** Sandbox runner → its thread, kept after the row is gone (`sandboxThreadOfRunner`). */
const knownSandboxes = new Map<string, string>();
/** Sandboxes `knownSandboxes` keeps at most; full, the one read longest ago goes. */
const KNOWN_SANDBOXES_MAX = 5_000;

/** Highest policy version this instance has seen; -1 = not read yet. */
let knownVersion = -1;

/**
 * Scope changes made on this instance, whether or not their DB bump succeeded.
 * Kept apart from `knownVersion`, which must never pass the DB's version: until
 * the DB caught up nothing would be cached, and a bump by another instance onto
 * the same number would go unseen.
 */
let localEpoch = 0;

/** Tag of a read whose policy version could not be read: it never equals a current one. */
const UNREADABLE_VERSION = -2;

function fresh<T>(entry: CacheEntry<T> | undefined): entry is CacheEntry<T> {
  return (
    !!entry &&
    entry.version === currentRunnerPolicyVersion() &&
    Date.now() - entry.at < CACHE_TTL_MS
  );
}

type ScopeChangeListener = (change: { runnerId?: string; projectId?: string }) => void;
const listeners = new Set<ScopeChangeListener>();

/** Subscribe to scope changes (e.g. to evict routing caches). Returns unsubscribe. */
export function onRunnerScopeChange(listener: ScopeChangeListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function clearLocal(change: { runnerId?: string; projectId?: string }) {
  if (change.runnerId) runnerCache.delete(change.runnerId);
  if (change.projectId) policyCache.delete(change.projectId);
  if (!change.runnerId && !change.projectId) {
    runnerCache.clear();
    policyCache.clear();
    sandboxByThreadCache.clear();
  }
  for (const listener of listeners) {
    try {
      listener(change);
    } catch (e) {
      log.warn('Runner scope listener failed', {
        namespace: 'runner-scope',
        error: errorMessage(e),
      });
    }
  }
}

/**
 * How long one read of the policy version is trusted before the next read
 * queries the DB again. Agent events check scope several times each, and at
 * streaming rates a query per check (issue #217) dominated the event path, so
 * reads inside this window share one query. Changes made on THIS instance
 * still apply at once (the writers clear the local caches and advance the
 * known version); a change made on ANOTHER instance applies here within this
 * window instead of on the very next read. 0 disables the memo.
 */
const DEFAULT_VERSION_SYNC_WINDOW_MS = 1_000;
let versionSyncWindowMs = DEFAULT_VERSION_SYNC_WINDOW_MS;

/** Last successful version read: the DB's version and when it was read. */
let lastVersionSync: { version: number; at: number } | null = null;
/** The version read in flight, shared by every caller that arrives meanwhile. */
let versionSyncInFlight: Promise<number> | null = null;

/**
 * Read the DB policy version and drop every cache entry from an older one.
 * Returns the version to tag entries read after this call with: the DB's plus
 * this instance's own changes up to the moment of the CALL, so a change made
 * from then on leaves the entry out of date even if its bump fails. If the
 * version cannot be read, returns a fresh sentinel so nothing is served from
 * (or kept in) the cache — fail closed to the DB, never to a stale answer.
 *
 * Reads within `versionSyncWindowMs` of the last successful one reuse it, and
 * concurrent reads share one query.
 */
export async function syncRunnerPolicyVersion(): Promise<number> {
  const epoch = localEpoch;
  const version = await syncDbPolicyVersion();
  return version === UNREADABLE_VERSION ? UNREADABLE_VERSION : version + epoch;
}

function syncDbPolicyVersion(): Promise<number> {
  if (
    lastVersionSync &&
    lastVersionSync.version === knownVersion &&
    Date.now() - lastVersionSync.at < versionSyncWindowMs
  ) {
    return Promise.resolve(lastVersionSync.version);
  }
  if (versionSyncInFlight) return versionSyncInFlight;
  const inFlight = readRunnerPolicyVersion().finally(() => {
    if (versionSyncInFlight === inFlight) versionSyncInFlight = null;
  });
  versionSyncInFlight = inFlight;
  return inFlight;
}

async function readRunnerPolicyVersion(): Promise<number> {
  const startedAt = Date.now();
  let version: number;
  try {
    const [row] = await db
      .select({ version: runnerPolicyVersion.version })
      .from(runnerPolicyVersion)
      .where(eq(runnerPolicyVersion.id, 1));
    // A missing row (migration 092 seeds it) cannot prove the cache is
    // current either: bumps would update nothing.
    if (!row) throw new Error('runner_policy_version row is missing');
    version = Number(row.version);
  } catch (error) {
    log.warn('Runner policy version unavailable — routing caches bypassed', {
      namespace: 'runner-scope',
      error: errorMessage(error),
    });
    clearLocal({});
    knownVersion = -1;
    lastVersionSync = null;
    return UNREADABLE_VERSION;
  }
  if (version > knownVersion) {
    if (knownVersion !== -1) clearLocal({});
    knownVersion = version;
  }
  // Memoise only a read that is the version the caches trust (a local bump
  // may have moved past it while the query ran).
  lastVersionSync = version === knownVersion ? { version, at: startedAt } : null;
  return version;
}

/**
 * The policy version the caches currently trust, in the terms of
 * `syncRunnerPolicyVersion` (also for caches outside this module).
 */
export function currentRunnerPolicyVersion(): number {
  // Not read yet, or unreadable: no tag equals it, whatever the epoch.
  return knownVersion === -1 ? -1 : knownVersion + localEpoch;
}

/**
 * Record a scope change: drop this instance's cached entries now, refuse those
 * that reads already in flight will still store, and bump the DB version so
 * every other instance drops theirs on its next read. Awaited by the request
 * that made the change, after the change is written.
 */
async function invalidateRunnerScope(change: { runnerId?: string; projectId?: string } = {}) {
  localEpoch += 1;
  clearLocal(change);
  try {
    const [row] = await db
      .update(runnerPolicyVersion)
      .set({ version: sql`${runnerPolicyVersion.version} + 1` })
      .where(eq(runnerPolicyVersion.id, 1))
      .returning({ version: runnerPolicyVersion.version });
    if (!row) throw new Error('runner_policy_version row is missing');
    knownVersion = Math.max(knownVersion, Number(row.version));
    lastVersionSync = { version: knownVersion, at: Date.now() };
  } catch (error) {
    // The next read must go to the DB, not reuse a version from before this change.
    lastVersionSync = null;
    // Other instances keep their caches until the TTL: make that loud.
    log.error('Runner policy version bump failed — other instances may serve stale routing', {
      namespace: 'runner-scope',
      error: errorMessage(error),
    });
  }
}

/** Record that runners were deleted (their cached scope must not be served). */
type RunnersDeletedListener = (runnerIds: readonly string[]) => void;
const deletedListeners = new Set<RunnersDeletedListener>();

/**
 * Subscribe to runner deletions on this instance (the gRPC server ends the
 * deleted runners' sessions). Returns unsubscribe. Another instance learns of
 * the deletion through the data channel's check instead (`registeredRunner`).
 */
export function onRunnersDeleted(listener: RunnersDeletedListener): () => void {
  deletedListeners.add(listener);
  return () => deletedListeners.delete(listener);
}

const suspendedListeners = new Set<RunnersDeletedListener>();

/**
 * Subscribe to runners losing their access while their row stays (the owner's
 * account was banned). Returns unsubscribe.
 */
export function onRunnersSuspended(listener: RunnersDeletedListener): () => void {
  suspendedListeners.add(listener);
  return () => suspendedListeners.delete(listener);
}

async function notifyRunnersEnded(
  runnerIds: string[],
  toNotify: ReadonlySet<RunnersDeletedListener>,
): Promise<void> {
  if (runnerIds.length === 0) return;
  for (const runnerId of runnerIds) clearLocal({ runnerId });
  for (const listener of toNotify) {
    try {
      listener(runnerIds);
    } catch (e) {
      log.warn('Runner end-of-access listener failed', {
        namespace: 'runner-scope',
        error: errorMessage(e),
      });
    }
  }
  sandboxByThreadCache.clear();
  await invalidateRunnerScope({});
}

export async function runnersDeleted(runnerIds: string[]): Promise<void> {
  await notifyRunnersEnded(runnerIds, deletedListeners);
}

/** Record that the owner of these runners was banned: they have no scope while the ban holds. */
export async function runnersSuspended(runnerIds: string[]): Promise<void> {
  await notifyRunnersEnded(runnerIds, suspendedListeners);
}

/** Test helper. */
export function resetRunnerScopeCache() {
  runnerCache.clear();
  knownSandboxes.clear();
  policyCache.clear();
  sandboxByThreadCache.clear();
  knownVersion = -1;
  localEpoch = 0;
  lastVersionSync = null;
  versionSyncInFlight = null;
  versionSyncWindowMs = DEFAULT_VERSION_SYNC_WINDOW_MS;
}

/** Test helper: how long a version read is reused (0 = query on every read). */
export function setRunnerPolicyVersionSyncWindowMs(ms: number) {
  versionSyncWindowMs = ms;
  lastVersionSync = null;
}

// ── Reads ──────────────────────────────────────────────────

function parseRunnerRole(role: string): RunnerRole {
  return role === 'dedicated' || role === 'sandbox' ? role : 'general';
}

/**
 * A runner's scope record; null when its row is gone or its owner is banned
 * (an open stream on another instance outlives the ban, so it must have no
 * scope here either). The ban is evaluated on each read, so one with an expiry
 * ends on time whatever the cache holds.
 */
async function getRunnerScopeRecord(runnerId: string): Promise<RunnerScopeRecord | null> {
  const row = await readRunnerRow(runnerId);
  return row && !isBanActive(row.ownerBan) ? row.record : null;
}

async function readRunnerRow(runnerId: string): Promise<CachedRunner | null> {
  const version = await syncRunnerPolicyVersion();
  const cached = runnerCache.get(runnerId);
  if (fresh(cached)) return cached.value;
  const [row] = await db
    .select({
      id: runners.id,
      userId: runners.userId,
      role: runners.role,
      threadId: runners.threadId,
      banned: user.banned,
      banExpires: user.banExpires,
    })
    .from(runners)
    .leftJoin(user, eq(user.id, runners.userId))
    .where(eq(runners.id, runnerId));
  const isDefault =
    row?.role === 'general' && !!row.userId && (await defaultRunnerOf(row.userId)) === row.id;
  const value: CachedRunner | null = row
    ? {
        record: {
          id: row.id,
          userId: row.userId,
          role: parseRunnerRole(row.role),
          threadId: row.role === 'sandbox' ? row.threadId : null,
          isDefault,
        },
        ownerBan: { banned: row.banned, banExpires: row.banExpires },
      }
    : null;
  if (value) noteSandbox(value.record);
  runnerCache.set(runnerId, { value, at: Date.now(), version });
  return value;
}

/** The default runner the user chose, or null. One that was removed is no choice. */
async function chosenDefaultRunner(userId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: runners.id })
    .from(userProfiles)
    .innerJoin(runners, eq(runners.id, userProfiles.generalRunnerId))
    .where(
      and(eq(userProfiles.userId, userId), eq(runners.userId, userId), eq(runners.role, 'general')),
    );
  return row?.id ?? null;
}

/** The user's only runner, or null when they have none or several. */
async function onlyRunnerOf(userId: string): Promise<string | null> {
  const rows = await db
    .select({ id: runners.id })
    .from(runners)
    .where(and(eq(runners.userId, userId), eq(runners.role, 'general')))
    .limit(2);
  return rows.length === 1 ? rows[0].id : null;
}

/** The user's default runner: the chosen one, else their only one; null when they must choose. */
export async function defaultRunnerOf(userId: string): Promise<string | null> {
  return (await chosenDefaultRunner(userId)) ?? (await onlyRunnerOf(userId));
}

/** The user's own machines: every runner of theirs but the sandboxes. */
export async function machineIdsOf(userId: string): Promise<string[]> {
  const rows = await db
    .select({ id: runners.id })
    .from(runners)
    .where(and(eq(runners.userId, userId), ne(runners.role, 'sandbox')));
  return rows.map((r) => r.id);
}

async function getProjectRunnerPolicy(projectId: string): Promise<ProjectRunnerPolicy | null> {
  const version = await syncRunnerPolicyVersion();
  const cached = policyCache.get(projectId);
  if (fresh(cached)) return cached.value;
  const [project] = await db
    .select({ id: projects.id, userId: projects.userId })
    .from(projects)
    .where(eq(projects.id, projectId));
  let value: ProjectRunnerPolicy | null = null;
  if (project) {
    const [settings] = await db
      .select({ dedicatedRunnerId: projectRunnerSettings.dedicatedRunnerId })
      .from(projectRunnerSettings)
      .where(eq(projectRunnerSettings.projectId, projectId));
    value = {
      projectId,
      ownerId: project.userId,
      dedicatedRunnerId: settings?.dedicatedRunnerId ?? null,
    };
  }
  policyCache.set(projectId, { value, at: Date.now(), version });
  return value;
}

/** May `runnerId` serve / read / write anything belonging to `projectId`? */
export async function canRunnerAccessProject(runnerId: string, projectId: string) {
  const [runner, policy] = await Promise.all([
    getRunnerScopeRecord(runnerId),
    getProjectRunnerPolicy(projectId),
  ]);
  if (!runner || !policy) return false;
  return evaluateRunnerAccess(runner, policy);
}

/**
 * Whether the runner lost the work of a project (null = a scratch thread) for
 * good: it was removed, or another runner was chosen. A banned owner's runner
 * has no access while the ban holds, and neither has any runner while the user
 * must choose a default, but they lost nothing.
 */
export async function runnerLostWork(runnerId: string, projectId: string | null): Promise<boolean> {
  const row = await readRunnerRow(runnerId);
  if (!row) return true;
  const { record } = row;
  const policy = projectId === null ? null : await getProjectRunnerPolicy(projectId);
  if (projectId !== null && !policy) return false;
  if (policy ? evaluateRunnerAccess(record, policy) : record.isDefault) return false;
  if (policy?.dedicatedRunnerId && policy.ownerId === record.userId) return true;
  return !!record.userId && (await defaultRunnerOf(record.userId)) !== null;
}

/** Whether the runner is the one stored for the project (null = scratch), whatever the default is. */
export async function isRunnerOfProject(
  runnerId: string,
  projectId: string | null,
): Promise<boolean> {
  if (projectId === null) return false;
  return (await getProjectRunnerPolicy(projectId))?.dedicatedRunnerId === runnerId;
}

/**
 * The runner, with the thread it is bound to when it is a sandbox; null when its
 * row is gone or its owner is banned. One read answers both questions: a check
 * that asks them apart may find the row, then not, and take a sandbox deleted
 * in between for a general runner.
 */
export async function registeredRunner(
  runnerId: string,
): Promise<{ boundThread: string | null } | null> {
  const runner = await getRunnerScopeRecord(runnerId);
  return runner && { boundThread: runner.threadId ?? null };
}

/**
 * The thread a `sandbox` runner is bound to, or null for any other runner. A
 * runner this process knew as a sandbox stays one once its row is gone: the
 * request it was deleted during is still handled as a sandbox's.
 */
export async function sandboxThreadOfRunner(runnerId: string): Promise<string | null> {
  const runner = await registeredRunner(runnerId);
  return runner ? runner.boundThread : (knownSandboxes.get(runnerId) ?? null);
}

/** Note what a stored row says the runner is, for `sandboxThreadOfRunner`. */
function noteSandbox({ id, threadId }: RunnerScopeRecord): void {
  knownSandboxes.delete(id);
  if (!threadId) return;
  knownSandboxes.set(id, threadId);
  if (knownSandboxes.size <= KNOWN_SANDBOXES_MAX) return;
  const [oldest] = knownSandboxes.keys();
  knownSandboxes.delete(oldest);
}

/**
 * The sandbox runner bound to `threadId`, or null when the thread has none.
 * When set, it is the ONLY runner that may serve the thread.
 */
export async function sandboxRunnerIdForThread(threadId: string): Promise<string | null> {
  const version = await syncRunnerPolicyVersion();
  const cached = sandboxByThreadCache.get(threadId);
  if (fresh(cached)) return cached.value;
  const [row] = await db
    .select({ id: runners.id })
    .from(runners)
    .where(and(eq(runners.threadId, threadId), eq(runners.role, 'sandbox')));
  const value = row?.id ?? null;
  if (sandboxByThreadCache.size >= SANDBOX_BY_THREAD_CACHE_MAX) sandboxByThreadCache.clear();
  sandboxByThreadCache.set(threadId, { value, at: Date.now(), version });
  return value;
}

/** Projectless work (scratch threads, folder browsing, adding local projects). */
export async function canRunnerServeProjectless(runnerId: string) {
  const runner = await getRunnerScopeRecord(runnerId);
  return !!runner && runner.role !== 'sandbox' && runner.isDefault === true;
}

/**
 * The runner stored for the owner's project, the only one that may serve it.
 * Null when none is, or for a collaborator: the user's default runner then does.
 */
export async function runnerIdOfProject(projectId: string, userId: string): Promise<string | null> {
  const policy = await getProjectRunnerPolicy(projectId);
  return policy?.ownerId === userId ? policy.dedicatedRunnerId : null;
}

/** The ONE runner that may serve the user's project (null = projectless work), or null when they must choose. */
export async function runnerIdFor(
  userId: string,
  projectId: string | null,
): Promise<string | null> {
  const stored = projectId && (await runnerIdOfProject(projectId, userId));
  return stored || defaultRunnerOf(userId);
}

/** Why no runner of the user serves the project (null = projectless work) now. */
export async function unavailableRunnerReason(
  userId: string,
  projectId: string | null,
): Promise<'project-runner-offline' | 'general-runner-offline' | 'runner-not-chosen'> {
  const stored = projectId && (await runnerIdOfProject(projectId, userId));
  if (stored) return (await readRunnerRow(stored)) ? 'project-runner-offline' : 'runner-not-chosen';
  const mustChoose =
    (await defaultRunnerOf(userId)) === null && (await machineIdsOf(userId)).length > 0;
  return mustChoose ? 'runner-not-chosen' : 'general-runner-offline';
}

export interface ProjectRunnerSettingsView {
  projectId: string;
  /** The runner that serves the project; null when its owner must choose one. */
  dedicatedRunnerId: string | null;
  hasGithubToken: boolean;
}

/** The runner of the project, or its owner's default; null when it was removed or none is chosen. */
async function servingRunnerId(policy: ProjectRunnerPolicy): Promise<string | null> {
  const stored = policy.dedicatedRunnerId;
  if (!stored) return defaultRunnerOf(policy.ownerId);
  return (await readRunnerRow(stored)) ? stored : null;
}

export async function getProjectRunnerSettings(
  projectId: string,
): Promise<ProjectRunnerSettingsView | null> {
  const policy = await getProjectRunnerPolicy(projectId);
  if (!policy) return null;
  const [settings] = await db
    .select({ githubToken: projectRunnerSettings.githubToken })
    .from(projectRunnerSettings)
    .where(eq(projectRunnerSettings.projectId, projectId));
  return {
    projectId,
    dedicatedRunnerId: await servingRunnerId(policy),
    hasGithubToken: !!settings?.githubToken,
  };
}

/** Encrypted project GitHub token, or null when the project inherits the user's. */
async function getProjectGithubTokenCiphertext(projectId: string): Promise<string | null> {
  const [settings] = await db
    .select({ githubToken: projectRunnerSettings.githubToken })
    .from(projectRunnerSettings)
    .where(eq(projectRunnerSettings.projectId, projectId));
  return settings?.githubToken ?? null;
}

// ── Writes ─────────────────────────────────────────────────

export async function setRunnerRole(runnerId: string, role: RunnerRole): Promise<void> {
  await db.update(runners).set({ role }).where(eq(runners.id, runnerId));
  await invalidateRunnerScope({ runnerId });
}

/** Make `runnerId` the sandbox runner of `threadId` (it then serves nothing else). */
export async function bindSandboxRunner(runnerId: string, threadId: string): Promise<void> {
  await db.update(runners).set({ role: 'sandbox', threadId }).where(eq(runners.id, runnerId));
  sandboxByThreadCache.delete(threadId);
  await invalidateRunnerScope({ runnerId });
}

/** Whether the user may choose the runner, for a project or as their default: theirs, and no sandbox. */
export async function mayChooseRunner(userId: string, runnerId: string): Promise<boolean> {
  const runner = await getRunnerScopeRecord(runnerId);
  // A sandbox is one thread's machine, where others may work: it never serves anything else.
  return runner?.userId === userId && runner.role !== 'sandbox';
}

/**
 * Choose the user's default runner. Their projects without a runner, or whose
 * runner was removed, get it; the others keep theirs.
 */
export async function setDefaultRunner(userId: string, runnerId: string): Promise<boolean> {
  if (!(await mayChooseRunner(userId, runnerId))) return false;
  const now = new Date().toISOString();
  await db.update(runners).set({ role: 'general' }).where(eq(runners.id, runnerId));
  const updated = await db
    .update(userProfiles)
    .set({ generalRunnerId: runnerId, updatedAt: now })
    .where(eq(userProfiles.userId, userId))
    .returning({ id: userProfiles.id });
  if (updated.length === 0) {
    await db.insert(userProfiles).values({
      id: nanoid(),
      userId,
      generalRunnerId: runnerId,
      createdAt: now,
      updatedAt: now,
    });
  }
  const withoutRunner = await db
    .select({ id: projects.id })
    .from(projects)
    .leftJoin(projectRunnerSettings, eq(projectRunnerSettings.projectId, projects.id))
    .leftJoin(runners, eq(runners.id, projectRunnerSettings.dedicatedRunnerId))
    .where(
      and(
        eq(projects.userId, userId),
        or(isNull(projectRunnerSettings.dedicatedRunnerId), isNull(runners.id)),
      ),
    );
  for (const { id } of withoutRunner) await upsertSettings(id, { dedicatedRunnerId: runnerId });
  await invalidateRunnerScope();
  return true;
}

/**
 * Store the user's only runner as their default, so linking another machine
 * later changes nothing. Called around a registration; a choice is never replaced.
 */
export async function keepOnlyRunnerAsDefault(userId: string): Promise<void> {
  if (await chosenDefaultRunner(userId)) return;
  const only = await onlyRunnerOf(userId);
  if (only) await setDefaultRunner(userId, only);
}

/** Give a project just created its owner's default runner, if they have one. */
export async function giveDefaultRunner(projectId: string, ownerId: string): Promise<void> {
  const runnerId = await defaultRunnerOf(ownerId);
  if (!runnerId) return;
  await upsertSettings(projectId, { dedicatedRunnerId: runnerId });
  await invalidateRunnerScope({ projectId });
}

async function upsertSettings(
  projectId: string,
  patch: { dedicatedRunnerId?: string | null; githubToken?: string | null },
) {
  const now = new Date().toISOString();
  await db
    .insert(projectRunnerSettings)
    .values({
      projectId,
      dedicatedRunnerId: patch.dedicatedRunnerId ?? null,
      githubToken: patch.githubToken ?? null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: projectRunnerSettings.projectId,
      set: { ...patch, updatedAt: now },
    });
}

/**
 * Choose the runner of `projectId`, one of its owner's.
 * Returns the runner that LOST access, so callers can stop its sessions.
 */
export async function setProjectRunner(
  projectId: string,
  ownerId: string,
  runnerId: string,
): Promise<{ ok: boolean; revokedRunnerIds: string[] }> {
  const before = await getProjectRunnerPolicy(projectId);
  if (before?.ownerId !== ownerId || !(await mayChooseRunner(ownerId, runnerId))) {
    return { ok: false, revokedRunnerIds: [] };
  }
  const previous = await servingRunnerId(before);
  await upsertSettings(projectId, { dedicatedRunnerId: runnerId });
  await invalidateRunnerScope({ projectId });
  return { ok: true, revokedRunnerIds: previous && previous !== runnerId ? [previous] : [] };
}

/** Store (encrypted) or clear the project's GitHub token override. */
async function setProjectGithubTokenCiphertext(
  projectId: string,
  ciphertext: string | null,
): Promise<void> {
  await upsertSettings(projectId, { githubToken: ciphertext });
}

/**
 * The single project a dedicated runner is pinned to, if exactly one. Used when
 * a runner asks for project-scoped credentials without naming the project.
 */
async function soleDedicatedProject(runnerId: string): Promise<string | null> {
  const runner = await getRunnerScopeRecord(runnerId);
  if (runner?.role !== 'dedicated') return null;
  const rows = await db
    .select({ projectId: projectRunnerSettings.projectId })
    .from(projectRunnerSettings)
    .where(eq(projectRunnerSettings.dedicatedRunnerId, runnerId));
  return rows.length === 1 ? rows[0].projectId : null;
}

/**
 * GitHub token for a git operation: the project's own token when it has one,
 * `runnerId` may access the project and belongs to the project's OWNER. The
 * token is the owner's credential (only they set it), so a collaborator of any
 * role gets `null` and the caller falls back to that user's personal token,
 * the same rule as `github-app/access-cap-token.ts`.
 */
export async function resolveProjectGithubToken(
  runnerId: string,
  projectId?: string | null,
): Promise<string | null> {
  const pid = projectId || (await soleDedicatedProject(runnerId));
  if (!pid || !(await canRunnerAccessProject(runnerId, pid))) return null;
  const [runner, policy] = await Promise.all([
    getRunnerScopeRecord(runnerId),
    getProjectRunnerPolicy(pid),
  ]);
  if (!runner?.userId || runner.userId !== policy?.ownerId) return null;
  const ciphertext = await getProjectGithubTokenCiphertext(pid);
  return ciphertext ? decrypt(ciphertext) : null;
}

/**
 * The project's GitHub token, for the server's own use only (checking a sandbox
 * thread owner's access to the repository, sandbox-github-app-tokens): it never
 * leaves the server.
 */
export async function serverSideProjectGithubToken(projectId: string): Promise<string | null> {
  const ciphertext = await getProjectGithubTokenCiphertext(projectId);
  return ciphertext ? decrypt(ciphertext) : null;
}

/** Set (plaintext, encrypted at rest) or clear the project's GitHub token. */
export async function setProjectGithubToken(projectId: string, token: string | null) {
  await setProjectGithubTokenCiphertext(projectId, token ? encrypt(token) : null);
}

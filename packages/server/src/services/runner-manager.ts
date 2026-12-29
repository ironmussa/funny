/**
 * Runner management service for the central server.
 * Handles registration, heartbeat, task dispatch, and project assignments.
 */

import { deriveRunnerForwardingKey } from '@funny/shared/auth/runner-keys';
import { errorMessage } from '@funny/shared/errors';
import type {
  AdvertisedProvider,
  RunnerInfo,
  RunnerRegisterRequest,
  RunnerRegisterResponse,
  RunnerHeartbeatRequest,
  UnavailableModel,
  RunnerTask,
  RunnerTaskPayload,
  RunnerTaskResultRequest,
  RunnerProjectAssignment,
  AssignProjectRequest,
  UnassignProjectRequest,
} from '@funny/shared/runner-protocol';
import { eq, and, lt, ne, or, isNull, inArray, sql } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { z } from 'zod';

import { db } from '../db/index.js';
import { runners, runnerTasks, runnerProjectAssignments, user } from '../db/schema.js';
import { log } from '../lib/logger.js';
import { hashToken, readStoredToken, storeToken } from '../lib/stored-token.js';
import { isString } from '../lib/value-guards.js';
import { isBanActive } from './account-state.js';
import { interruptActivitiesOfRunner } from './activities/activity-service.js';
import { revokeThreadProvisionTokens } from './runner-provision-tokens.js';
import {
  bindSandboxRunner,
  canRunnerAccessProject,
  generalRunnerIdsForUser,
  pinnedRunnerIdsForProject,
  runnersDeleted,
  runnersSuspended,
} from './runner-scope.js';

const HEARTBEAT_TIMEOUT_MS = 60_000;

/**
 * A deleted runner never reports again: bump the scope policy, and mark its
 * running activities `interrupted` (track-background-activities, design D4).
 */
async function onRunnersDeleted(runnerIds: string[]): Promise<void> {
  await runnersDeleted(runnerIds);
  for (const runnerId of runnerIds) {
    await interruptActivitiesOfRunner(runnerId).catch((error) =>
      log.warn('Failed to interrupt the activities of a deleted runner', {
        namespace: 'activities',
        runnerId,
        error: errorMessage(error),
      }),
    );
  }
}

// ── Per-runner advertised providers (provider-manifest-loader §3.2) ──────────
// External providers a runner installed, advertised on register + heartbeat.
// In-memory: re-sent on every heartbeat, so a server restart self-heals within
// one heartbeat cycle. Keyed by runnerId; only the public face is stored (the
// runner keeps spawn/quirks local).
const advertisedByRunner = new Map<string, AdvertisedProvider[]>();

/** Record (or clear) the providers a runner advertised. */
function setAdvertisedProviders(
  runnerId: string,
  providers: AdvertisedProvider[] | undefined,
): void {
  if (providers && providers.length > 0) advertisedByRunner.set(runnerId, providers);
  else advertisedByRunner.delete(runnerId);
}

/** Providers advertised by a specific runner. */
export function getAdvertisedProviders(runnerId: string): AdvertisedProvider[] {
  return advertisedByRunner.get(runnerId) ?? [];
}

/**
 * Providers advertised by the user's online runner. Per-runner by design — two
 * users with different runners see different provider sets (same as model
 * discovery). Returns [] when the user has no online runner.
 */
export async function getAdvertisedProvidersForUser(userId: string): Promise<AdvertisedProvider[]> {
  const runnerId = await findAnyRunnerForUser(userId);
  return runnerId ? getAdvertisedProviders(runnerId) : [];
}

// ── Active built-in ACP providers (lean-core §3) ────────────────────────────
// The built-in ACP providers a runner currently has active (may be trimmed via
// FUNNY_PROVIDERS). The client hides inactive built-ins from the picker.
// `null` = the runner didn't advertise a set (don't filter — no regression).
const activeBuiltinsByRunner = new Map<string, string[]>();

/** Record (or clear) the active built-in set a runner advertised. */
function setActiveBuiltins(runnerId: string, ids: string[] | undefined): void {
  if (ids) activeBuiltinsByRunner.set(runnerId, ids);
  else activeBuiltinsByRunner.delete(runnerId);
}

/** The active built-in set for the user's online runner, or null if unknown. */
export async function getActiveBuiltinsForUser(userId: string): Promise<string[] | null> {
  const runnerId = await findAnyRunnerForUser(userId);
  if (!runnerId) return null;
  return activeBuiltinsByRunner.get(runnerId) ?? null;
}

// ── Per-provider availability (model-picker-availability §2) ─────────────────
// Which active providers can actually run on a runner (CLI resolvable). The
// client greys out active-but-unavailable providers. `null` = no runner / not
// advertised → the client treats availability as unknown and does not gate.
const availableByRunner = new Map<string, string[]>();

/** Record (or clear) the available-provider set a runner advertised. */
function setAvailableProviders(runnerId: string, ids: string[] | undefined): void {
  if (ids) availableByRunner.set(runnerId, ids);
  else availableByRunner.delete(runnerId);
}

/** The available-provider set for the user's online runner, or null if unknown
 *  (no runner → the picker renders the no-runner state). */
export async function getAvailableProvidersForUser(userId: string): Promise<string[] | null> {
  const runnerId = await findAnyRunnerForUser(userId);
  if (!runnerId) return null;
  return availableByRunner.get(runnerId) ?? null;
}

// ── Models a runner does not offer (claude-cli-from-host) ────────────────────
// Claude models the runner's Claude Code is too old for. A runner writes this
// about itself, so it only ever narrows that runner's own picker.
const unavailableModelsByRunner = new Map<string, UnavailableModel[]>();
const MAX_UNAVAILABLE_MODELS = 100;

const unavailableModelSchema = z.object({
  model: z.string().min(1).max(100),
  needs: z.string().min(1).max(32),
});

/** Record (or clear) the models a runner said it does not offer, keeping only well-formed entries. */
function setUnavailableModels(runnerId: string, models: UnavailableModel[] | undefined): void {
  if (!Array.isArray(models)) {
    unavailableModelsByRunner.delete(runnerId);
    return;
  }
  const valid: UnavailableModel[] = [];
  for (const entry of models.slice(0, MAX_UNAVAILABLE_MODELS)) {
    const parsed = unavailableModelSchema.safeParse(entry);
    if (parsed.success) valid.push(parsed.data);
  }
  unavailableModelsByRunner.set(runnerId, valid);
}

/** The models the user's online runner does not offer, or null if unknown. */
export async function getUnavailableModelsForUser(
  userId: string,
): Promise<UnavailableModel[] | null> {
  const runnerId = await findAnyRunnerForUser(userId);
  if (!runnerId) return null;
  return unavailableModelsByRunner.get(runnerId) ?? null;
}

/** Record what a runner says about its providers, on register and on every heartbeat. */
function recordAdvertisement(
  runnerId: string,
  req: Pick<
    RunnerHeartbeatRequest,
    'providers' | 'activeBuiltins' | 'availableProviders' | 'unavailableModels'
  >,
): void {
  setAdvertisedProviders(runnerId, req.providers);
  setActiveBuiltins(runnerId, req.activeBuiltins);
  setAvailableProviders(runnerId, req.availableProviders);
  setUnavailableModels(runnerId, req.unavailableModels);
}

/** Map a raw runner DB row to a RunnerInfo object. */
function toRunnerInfo(
  r: typeof runners.$inferSelect,
  assignedProjectIds: string[],
  now = Date.now(),
): RunnerInfo {
  const lastHb = new Date(r.lastHeartbeatAt).getTime();
  const isStale = now - lastHb > HEARTBEAT_TIMEOUT_MS;
  // SAFETY: runners.status is written only in this file, always 'online', 'busy' or 'offline'.
  const status = isStale ? 'offline' : (r.status as RunnerInfo['status']);

  return {
    runnerId: r.id,
    name: r.name,
    hostname: r.hostname,
    os: r.os,
    workspace: r.workspace ?? undefined,
    publicMediaUrl: r.publicMediaUrl ?? undefined,
    status,
    role: r.role === 'dedicated' ? 'dedicated' : 'general',
    // SAFETY: runners.active_thread_ids is written only here, as '[]' or the JSON of the
    // heartbeat's activeThreadIds array.
    activeThreadCount: (JSON.parse(r.activeThreadIds) as string[]).length,
    assignedProjectIds,
    registeredAt: r.registeredAt,
    lastHeartbeatAt: r.lastHeartbeatAt,
  };
}

// ── Registration ────────────────────────────────────────

/**
 * Registration response. Besides the bearer it carries the runner's OWN
 * forwarding key (security H1 — never the root `RUNNER_AUTH_SECRET`), so an
 * invite-token runner needs no shared secret, and its owner (security H7) so
 * the runner can restrict direct cookie auth to that user.
 */
function registerResponse(
  runnerId: string,
  token: string,
  userId: string | undefined,
): RunnerRegisterResponse {
  const rootSecret = process.env.RUNNER_AUTH_SECRET;
  return {
    runnerId,
    token,
    ownerUserId: userId ?? undefined,
    forwardingKey: rootSecret ? deriveRunnerForwardingKey(rootSecret, runnerId) : undefined,
  };
}

export async function registerRunner(
  req: RunnerRegisterRequest,
  userId?: string,
): Promise<RunnerRegisterResponse> {
  const now = new Date().toISOString();

  // Check if a runner with the same hostname already exists — reuse it.
  // When userId is provided, match runners owned by this user OR runners
  // that were previously registered without a userId (will be backfilled).
  // Never a sandbox's runner: its identity belongs to its thread, and a machine
  // of the user that happens to have the same hostname would take it over.
  const existing = await db
    .select({ id: runners.id, tokenHash: runners.tokenHash, tokenEnc: runners.tokenEnc })
    .from(runners)
    .where(
      and(
        eq(runners.hostname, req.hostname),
        ne(runners.role, 'sandbox'),
        userId ? or(eq(runners.userId, userId), isNull(runners.userId)) : undefined,
      ),
    )
    .limit(1);

  if (existing.length > 0) {
    const runnerId = existing[0].id;
    // The machine may already run with this bearer, so it gets the same one. It
    // gets a new one only when the stored copy cannot be read.
    const kept = readStoredToken(existing[0]);
    const token = kept ?? newRunnerToken();

    // Update existing runner — mark online, refresh heartbeat.
    // Also update userId if provided (backfills runners registered without one).
    const updateFields: Partial<typeof runners.$inferInsert> = {
      name: req.name,
      status: 'online',
      os: req.os,
      httpUrl: null,
      publicMediaUrl: req.publicMediaUrl ?? null,
      lastHeartbeatAt: now,
    };
    if (userId) {
      updateFields.userId = userId;
    }
    if (kept === null) Object.assign(updateFields, storeToken(token));
    await db.update(runners).set(updateFields).where(eq(runners.id, runnerId));

    log.info('Runner reconnected (reusing existing registration)', {
      namespace: 'runner',
      runnerId,
      hostname: req.hostname,
    });

    recordAdvertisement(runnerId, req);
    return registerResponse(runnerId, token, userId);
  }

  // New runner — create fresh registration
  return insertNewRunner(req, userId, now);
}

const newRunnerToken = () => `runner_${nanoid(32)}`;

async function insertNewRunner(
  req: RunnerRegisterRequest,
  userId: string | undefined,
  now: string,
  sandboxThreadId?: string,
): Promise<RunnerRegisterResponse> {
  const runnerId = nanoid();
  const token = newRunnerToken();

  await db.insert(runners).values({
    id: runnerId,
    name: req.name,
    hostname: req.hostname,
    userId: userId ?? null,
    ...storeToken(token),
    status: 'online',
    os: req.os,
    workspace: req.workspace ?? null,
    httpUrl: null,
    publicMediaUrl: req.publicMediaUrl ?? null,
    role: sandboxThreadId ? 'sandbox' : 'general',
    threadId: sandboxThreadId ?? null,
    activeThreadIds: '[]',
    registeredAt: now,
    lastHeartbeatAt: now,
  });

  log.info('Runner registered', {
    namespace: 'runner',
    runnerId,
    name: req.name,
    hostname: req.hostname,
    sandboxThreadId: sandboxThreadId ?? null,
  });

  recordAdvertisement(runnerId, req);
  return registerResponse(runnerId, token, userId);
}

/**
 * Register the sandbox runner of `threadId` (thread-sandboxes). Always creates a
 * NEW runner — never reuses one by hostname — so a provisioning token can never
 * re-role an existing general or dedicated runner.
 */
export async function registerSandboxRunner(
  req: RunnerRegisterRequest,
  userId: string,
  threadId: string,
): Promise<RunnerRegisterResponse> {
  const result = await insertNewRunner(req, userId, new Date().toISOString(), threadId);
  // Evict scope/routing caches that may still route the thread elsewhere.
  await bindSandboxRunner(result.runnerId, threadId);
  return result;
}

// ── Authentication ──────────────────────────────────────

/**
 * The runner a bearer token belongs to, or null when the token is unknown or
 * its owner's account was removed or is banned. A runner without an owner (a
 * row from before per-user runners) is refused too: registering it again gives
 * it one.
 */
export async function authenticateRunner(token: string): Promise<string | null> {
  const [row] = await db
    .select({ id: runners.id, banned: user.banned, banExpires: user.banExpires })
    .from(runners)
    .innerJoin(user, eq(user.id, runners.userId))
    .where(eq(runners.tokenHash, hashToken(token)));
  return row && !isBanActive(row) ? row.id : null;
}

// ── Heartbeat ───────────────────────────────────────────

export async function handleHeartbeat(
  runnerId: string,
  req: RunnerHeartbeatRequest,
): Promise<boolean> {
  // Verify runner still exists (may have been purged on server restart)
  const exists = await db
    .select({ id: runners.id })
    .from(runners)
    .where(eq(runners.id, runnerId))
    .limit(1);

  if (exists.length === 0) {
    return false;
  }

  const now = new Date().toISOString();
  const activeCount = req.activeThreadIds.length;

  // Presence (online / offline) belongs to the gRPC session: the HTTP heartbeat
  // only reports load. A runner whose gRPC session dropped is unreachable even
  // while its HTTP heartbeat keeps arriving, so it must stay offline until the
  // session comes back (markRunnerOnline), or routing would pick it.
  await db
    .update(runners)
    .set({
      status: sql`CASE WHEN ${runners.status} = 'offline' THEN 'offline' ELSE ${
        activeCount > 0 ? 'busy' : 'online'
      } END`,
      activeThreadIds: JSON.stringify(req.activeThreadIds),
      lastHeartbeatAt: now,
    })
    .where(eq(runners.id, runnerId));

  recordAdvertisement(runnerId, req);
  return true;
}

// ── Runner Listing ──────────────────────────────────────

export async function listRunners(): Promise<RunnerInfo[]> {
  const rows = await db.select().from(runners);
  const now = Date.now();

  const allAssignments = await db.select().from(runnerProjectAssignments);

  const assignmentsByRunner = new Map<string, string[]>();
  for (const a of allAssignments) {
    const list = assignmentsByRunner.get(a.runnerId) ?? [];
    list.push(a.projectId);
    assignmentsByRunner.set(a.runnerId, list);
  }

  return rows.map((r) => toRunnerInfo(r, assignmentsByRunner.get(r.id) ?? [], now));
}

export async function getRunner(runnerId: string): Promise<RunnerInfo | null> {
  const rows = await db.select().from(runners).where(eq(runners.id, runnerId));
  if (!rows[0]) return null;

  const assignments = await db
    .select({ projectId: runnerProjectAssignments.projectId })
    .from(runnerProjectAssignments)
    .where(eq(runnerProjectAssignments.runnerId, runnerId));

  return toRunnerInfo(
    rows[0],
    assignments.map((a) => a.projectId),
  );
}

/**
 * Return the owning user ID for a runner (raw DB column).
 *
 * Unlike {@link getRunner}, this exposes the `userId` column that `RunnerInfo`
 * intentionally hides — used by tenant-isolation checks in the gRPC operation
 * layer to reject cross-tenant requests from a compromised or
 * misconfigured runner. Returns `null` when the runner has no owner (legacy
 * rows pre-dating per-user runners).
 */
export async function getRunnerUserId(runnerId: string): Promise<string | null> {
  const rows = await db
    .select({ userId: runners.userId })
    .from(runners)
    .where(eq(runners.id, runnerId))
    .limit(1);
  return rows[0]?.userId ?? null;
}

// ── Project Assignment ──────────────────────────────────

export async function assignProject(
  runnerId: string,
  req: AssignProjectRequest,
): Promise<RunnerProjectAssignment> {
  const now = new Date().toISOString();

  await db
    .insert(runnerProjectAssignments)
    .values({
      runnerId,
      projectId: req.projectId,
      localPath: req.localPath,
      assignedAt: now,
    })
    .onConflictDoUpdate({
      target: [runnerProjectAssignments.runnerId, runnerProjectAssignments.projectId],
      set: { localPath: req.localPath, assignedAt: now },
    });

  log.info('Project assigned to runner', {
    namespace: 'runner',
    runnerId,
    projectId: req.projectId,
    localPath: req.localPath,
  });

  return {
    runnerId,
    projectId: req.projectId,
    localPath: req.localPath,
    assignedAt: now,
  };
}

export async function unassignProject(
  runnerId: string,
  req: UnassignProjectRequest,
): Promise<void> {
  await db
    .delete(runnerProjectAssignments)
    .where(
      and(
        eq(runnerProjectAssignments.runnerId, runnerId),
        eq(runnerProjectAssignments.projectId, req.projectId),
      ),
    );
}

export async function listAssignments(runnerId: string): Promise<RunnerProjectAssignment[]> {
  const rows = await db
    .select()
    .from(runnerProjectAssignments)
    .where(eq(runnerProjectAssignments.runnerId, runnerId));

  return rows.map((r) => ({
    runnerId: r.runnerId,
    projectId: r.projectId,
    localPath: r.localPath,
    assignedAt: r.assignedAt,
  }));
}

// ── Task Dispatch ───────────────────────────────────────

/**
 * Return the runnerId of any online GENERAL runner owned by `userId`.
 *
 * Used by no-projectId fallbacks (e.g. `pty:list`) that still must not
 * cross tenant boundaries. Returns `null` when the user has no connected
 * runner — callers must NOT fall back to another user's runner.
 */
export async function findAnyRunnerForUser(userId: string): Promise<string | null> {
  // Projectless work only ever lands on a GENERAL runner, the chosen one when the
  // user chose one (project-runner-binding).
  const ids = await generalRunnerIdsForUser(userId);
  if (ids.length === 0) return null;

  const allRunners = await listRunners();
  const statusById = new Map(allRunners.map((r) => [r.runnerId, r]));

  const candidates = ids
    .map((id) => statusById.get(id))
    .filter((r): r is RunnerInfo => r != null && r.status !== 'offline');

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    if (a.status === 'online' && b.status !== 'online') return -1;
    if (b.status === 'online' && a.status !== 'online') return 1;
    return a.activeThreadCount - b.activeThreadCount;
  });

  return candidates[0].runnerId;
}

/**
 * Resolve a runner for a project while enforcing tenant isolation.
 *
 * Only returns a runner whose `runners.userId` matches `userId` — preventing
 * browser sockets from routing PTY/agent traffic to another user's runner
 * (which has access to a different local $HOME, git credentials, etc). The
 * user id is required: there is no "any runner of the project" resolution
 * (runner-request-isolation).
 */
export async function findRunnerForProject(
  projectId: string,
  userId: string,
): Promise<{ runner: RunnerInfo; localPath: string } | null> {
  const assignments = await db
    .select()
    .from(runnerProjectAssignments)
    .where(eq(runnerProjectAssignments.projectId, projectId));
  const localPathByRunner = new Map(assignments.map((a) => [a.runnerId, a.localPath]));

  const projectRepo = await import('./project-repository.js');
  const project = await projectRepo.getProject(projectId);

  // Pinned project (project-runner-binding): only its dedicated runner/grants,
  // never a fallback. A freshly provisioned runner may not have reported its
  // checkout yet — use the project's stored path until it does.
  const pinned = await pinnedRunnerIdsForProject(projectId, userId);

  let candidateIds: string[];
  if (pinned) {
    candidateIds = pinned;
  } else {
    candidateIds = [];
    for (const { runnerId } of assignments) {
      if (await canRunnerAccessProject(runnerId, projectId)) candidateIds.push(runnerId);
    }
    if (candidateIds.length === 0) {
      // Orphaned project: no `runner_project_assignments` row of a runner that may
      // serve it (the general runner the user chose may not have reported it). This happens for
      // projects created after the runner advertised its project list (the
      // runner→server `runner:assign_project` round-trip is the only thing that
      // writes the row, and when it is lost the project stays orphaned until the
      // next runner restart re-runs assignLocalProjects). Fall back to the
      // owning user's general runner, using the project's stored path as cwd.
      // Safe under runner isolation: only the project owner's own runner.
      if (!project || project.userId !== userId || !project.path) return null;
      const fallbackRunnerId = await findAnyRunnerForUser(userId);
      if (!fallbackRunnerId) return null;
      candidateIds = [fallbackRunnerId];
    }
  }

  // Runner isolation: only runners owned by the requesting user are eligible.
  const ownedRows = await db
    .select({ id: runners.id })
    .from(runners)
    .where(eq(runners.userId, userId));
  const allowedRunnerIds = new Set(ownedRows.map((r) => r.id));
  if (allowedRunnerIds.size === 0) return null;

  const allRunners = await listRunners();
  const runnerMap = new Map(allRunners.map((r) => [r.runnerId, r]));

  const candidates: { runner: RunnerInfo; localPath: string }[] = [];
  for (const runnerId of new Set(candidateIds)) {
    const runner = runnerMap.get(runnerId);
    if (!runner || runner.status === 'offline') continue;
    if (!allowedRunnerIds.has(runnerId)) continue;
    if (!(await canRunnerAccessProject(runnerId, projectId))) continue;
    const localPath = localPathByRunner.get(runnerId) ?? project?.path;
    if (!localPath) continue;
    candidates.push({ runner, localPath });
  }

  if (candidates.length === 0) return null;

  // Pinned order is the user's preference; otherwise prefer online + least busy.
  if (!pinned) {
    candidates.sort((a, b) => {
      if (a.runner.status === 'online' && b.runner.status !== 'online') return -1;
      if (b.runner.status === 'online' && a.runner.status !== 'online') return 1;
      return a.runner.activeThreadCount - b.runner.activeThreadCount;
    });
  }

  return candidates[0];
}

export async function createRunnerTask(
  runnerId: string,
  threadId: string,
  type: RunnerTask['type'],
  payload: RunnerTaskPayload,
): Promise<RunnerTask> {
  const taskId = nanoid();
  const now = new Date().toISOString();

  await db.insert(runnerTasks).values({
    id: taskId,
    runnerId,
    type,
    threadId,
    payload: JSON.stringify(payload),
    status: 'pending',
    createdAt: now,
  });

  return { taskId, type, threadId, payload, createdAt: now };
}

export async function getPendingTasks(runnerId: string): Promise<RunnerTask[]> {
  const rows = await db
    .select()
    .from(runnerTasks)
    .where(and(eq(runnerTasks.runnerId, runnerId), eq(runnerTasks.status, 'pending')));

  // pending → running is a compare-and-set, so of two polls that read the same
  // pending task only one is handed it.
  const claimed = new Set<string>();
  if (rows.length > 0) {
    const ids = rows.map((r) => r.id);
    const updated = await db
      .update(runnerTasks)
      .set({ status: 'running' })
      .where(and(inArray(runnerTasks.id, ids), eq(runnerTasks.status, 'pending')))
      .returning({ id: runnerTasks.id });
    for (const row of updated) claimed.add(row.id);
  }

  return rows
    .filter((r) => claimed.has(r.id))
    .map((r) => ({
      taskId: r.id,
      // SAFETY: runner_tasks rows are inserted only by createRunnerTask, from its typed
      // RunnerTask['type'] and the JSON of its RunnerTaskPayload.
      type: r.type as RunnerTask['type'],
      threadId: r.threadId,
      // SAFETY: as above, payload is the JSON of createRunnerTask's RunnerTaskPayload.
      payload: JSON.parse(r.payload) as RunnerTaskPayload,
      createdAt: r.createdAt,
    }));
}

/**
 * Record a task result. Scoped to `runnerId` — the authenticated runner that
 * reports it — so a runner can never complete (or overwrite the result of)
 * another runner's task. Returns false when no task of that runner matched.
 */
export async function completeTask(
  runnerId: string,
  req: RunnerTaskResultRequest,
): Promise<boolean> {
  if (!isString(req?.taskId) || !req.taskId) return false;
  const now = new Date().toISOString();
  const updated = await db
    .update(runnerTasks)
    .set({
      status: req.success ? 'completed' : 'failed',
      resultData: req.data ? JSON.stringify(req.data) : null,
      resultError: req.error ?? null,
      completedAt: now,
    })
    // A task that already has a result keeps it.
    .where(
      and(
        eq(runnerTasks.id, req.taskId),
        eq(runnerTasks.runnerId, runnerId),
        inArray(runnerTasks.status, ['pending', 'running']),
      ),
    )
    .returning({ id: runnerTasks.id });
  return updated.length > 0;
}

/** Browser-reachable public media base URL for a runner (transport C), or null. */
export async function getRunnerPublicMediaUrl(runnerId: string): Promise<string | null> {
  const rows = await db
    .select({ publicMediaUrl: runners.publicMediaUrl })
    .from(runners)
    .where(eq(runners.id, runnerId));
  return rows[0]?.publicMediaUrl ?? null;
}

export async function removeRunner(runnerId: string): Promise<void> {
  await db.delete(runnerProjectAssignments).where(eq(runnerProjectAssignments.runnerId, runnerId));
  await db.delete(runners).where(eq(runners.id, runnerId));
  await onRunnersDeleted([runnerId]);
  log.info('Runner removed', { namespace: 'runner', runnerId });
}

/** Deletes runners with their project assignments, then runs the deletion hooks. */
async function deleteRunners(runnerIds: string[]): Promise<void> {
  if (runnerIds.length === 0) return;
  await db
    .delete(runnerProjectAssignments)
    .where(inArray(runnerProjectAssignments.runnerId, runnerIds));
  await db.delete(runners).where(inArray(runners.id, runnerIds));
  await onRunnersDeleted(runnerIds);
}

async function runnerIdsOfUser(userId: string): Promise<string[]> {
  const rows = await db.select({ id: runners.id }).from(runners).where(eq(runners.userId, userId));
  return rows.map((r) => r.id);
}

/**
 * End the access of every sandbox of a thread: the runners bound to it, and the
 * provisioning tokens a copied environment could still enroll one with.
 */
export async function revokeThreadSandboxRunners(threadId: string): Promise<void> {
  await revokeThreadProvisionTokens(threadId);
  const rows = await db
    .select({ id: runners.id })
    .from(runners)
    .where(and(eq(runners.threadId, threadId), eq(runners.role, 'sandbox')));
  await deleteRunners(rows.map((row) => row.id));
}

/** Delete every runner of a removed account and end its sessions. Returns how many. */
export async function deleteRunnersOfUser(userId: string): Promise<number> {
  const runnerIds = await runnerIdsOfUser(userId);
  await deleteRunners(runnerIds);
  return runnerIds.length;
}

/** End the open sessions of a banned account's runners, keeping their rows. Returns how many. */
export async function suspendRunnersOfUser(userId: string): Promise<number> {
  const runnerIds = await runnerIdsOfUser(userId);
  await runnersSuspended(runnerIds);
  return runnerIds.length;
}

/** Remove all runners that have been offline longer than the given threshold. */
export async function purgeOfflineRunners(olderThanMs = 60_000): Promise<number> {
  const cutoff = new Date(Date.now() - olderThanMs).toISOString();
  const stale = await db
    .select({ id: runners.id })
    .from(runners)
    .where(and(eq(runners.status, 'offline'), lt(runners.lastHeartbeatAt, cutoff)));

  const staleIds = stale.map((r) => r.id);
  await deleteRunners(staleIds);

  if (stale.length > 0) {
    log.info(`Purged ${stale.length} stale offline runner(s)`, {
      namespace: 'runner',
    });
  }
  return stale.length;
}

/**
 * Mark ALL runners as offline on server startup.
 * After a restart no runner has an active gRPC session, so mark them offline.
 * Runner records and project assignments remain intact while clients reconnect.
 */
export async function purgeAllRunners(): Promise<void> {
  await db.update(runners).set({ status: 'offline' });
  // Clear pending tasks — they're stale after a restart
  await db.delete(runnerTasks);
  log.info('Marked all runners offline (server restart)', {
    namespace: 'runner',
  });
}

/**
 * Mark a single runner as offline when its gRPC session disconnects.
 * This prevents the resolver from routing requests to a runner
 * that is no longer reachable through the runner data plane.
 */
export async function markRunnerOffline(runnerId: string): Promise<void> {
  await db.update(runners).set({ status: 'offline' }).where(eq(runners.id, runnerId));
  log.info('Runner marked offline (transport disconnected)', {
    namespace: 'runner',
    runnerId,
  });
}

/**
 * Mark an authenticated transport session online and refresh its presence.
 * Called on connect and on every gRPC heartbeat, so it keeps the load the HTTP
 * heartbeat last reported (busy while threads are active) instead of resetting
 * it to online every beat.
 */
export async function markRunnerOnline(runnerId: string): Promise<void> {
  await db
    .update(runners)
    .set({
      status: sql`CASE WHEN ${runners.activeThreadIds} = '[]' THEN 'online' ELSE 'busy' END`,
      lastHeartbeatAt: new Date().toISOString(),
    })
    .where(eq(runners.id, runnerId));
}

/**
 * Delete runners that haven't sent a heartbeat in 24 hours.
 * Prevents hostname-match from reusing stale runner records.
 */
export async function purgeStaleRunners(): Promise<void> {
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const stale = await db
    .select({ id: runners.id })
    .from(runners)
    .where(lt(runners.lastHeartbeatAt, cutoff));

  if (stale.length === 0) return;

  const staleIds = stale.map((r) => r.id);
  await deleteRunners(staleIds);
  log.info(`Purged ${staleIds.length} stale runner(s)`, {
    namespace: 'runner',
  });
}

/** List only the runners owned by a specific user. */
export async function listRunnersByUser(userId: string): Promise<RunnerInfo[]> {
  const rows = await db.select().from(runners).where(eq(runners.userId, userId));
  if (rows.length === 0) return [];

  const now = Date.now();
  const runnerIds = rows.map((r) => r.id);
  const userAssignments = await db
    .select()
    .from(runnerProjectAssignments)
    .where(inArray(runnerProjectAssignments.runnerId, runnerIds));

  const assignmentsByRunner = new Map<string, string[]>();
  for (const a of userAssignments) {
    const list = assignmentsByRunner.get(a.runnerId) ?? [];
    list.push(a.projectId);
    assignmentsByRunner.set(a.runnerId, list);
  }

  return rows.map((r) => toRunnerInfo(r, assignmentsByRunner.get(r.id) ?? [], now));
}

/** Delete a runner only if it belongs to the requesting user. Returns false if not found/owned. */
export async function removeRunnerForUser(runnerId: string, userId: string): Promise<boolean> {
  const rows = await db
    .select({ id: runners.id })
    .from(runners)
    .where(and(eq(runners.id, runnerId), eq(runners.userId, userId)));

  if (!rows[0]) return false;

  await db.delete(runners).where(eq(runners.id, runnerId));
  await onRunnersDeleted([runnerId]);
  log.info('Runner removed by owner', {
    namespace: 'runner',
    runnerId,
    userId,
  });
  return true;
}

/**
 * Keeps funny's copy of `.funny/automations/` as the default branch has it
 * (openspec repo-automations, D8 and D9): read when someone asks, and every 15
 * minutes for the projects in use. One process reads a project at a time.
 *
 * Which repository it is comes from the project OWNER's checkout alone, or from
 * what it said last. A member chooses the path of their own checkout, so theirs
 * could make the automations of others follow a repository they control.
 *
 * @domain subdomain: Automation
 * @domain type: app-service
 * @domain layer: application
 */

import { errorMessage } from '@funny/shared/errors';
import { err, ok, type Result } from 'neverthrow';

import { log } from '../../lib/logger.js';
import type { CodeHost, FactoryRepoReader, HostCallError } from '../factory/host/index.js';
import { storedDefinition, storedSources } from './definition.js';
import { type FollowDeps, followDefinitions } from './follow.js';
import { type KnownDefinition, planDefinitions } from './plan.js';
import { type LastRead, readDefinitions } from './read.js';
import * as store from './store.js';

const ns = 'automation';
const MINUTE_MS = 60_000;
const SYNC_EVERY_MS = 15 * MINUTE_MS;
/** Longer than any reading: a process that stopped halfway gives its turn back. */
const LEASE_MS = 5 * MINUTE_MS;
/** A project without a thread for this long is not read on its own. */
const ACTIVE_MS = 7 * 24 * 60 * MINUTE_MS;

export type SyncHost = Pick<
  CodeHost,
  'resolveRepo' | 'defaultBranchHead' | 'listFolderAt' | 'readFileAt'
>;

export interface SyncDeps extends FollowDeps {
  /** The host of this deployment's code, or null when it has none. */
  host: () => SyncHost | null;
  /** Whether a member may still act in the project. */
  mayWork: (userId: string, projectId: string) => Promise<boolean>;
  now?: () => Date;
}

const iso = ({ now }: SyncDeps, later = 0): string =>
  new Date((now?.() ?? new Date()).getTime() + later).toISOString();

/** What a member reads when the repository could not be read. */
function readFailure(error: HostCallError): string {
  switch (error.kind) {
    case 'no-access':
    case 'forbidden':
      return "The repository cannot be read: connect the deployment's GitHub App to it, with an account that has access";
    case 'not-found':
      return 'The repository was not found on GitHub';
    case 'rate-limited':
      return "GitHub's rate limit is used up; it will be read later";
    case 'transient':
      return 'GitHub did not answer; it will be read later';
    case 'conflict':
    case 'invalid':
      return error.detail ?? error.message;
  }
}

/** The project's repository: as its owner's checkout says, or as it said last. */
export async function repositoryOf(
  host: Pick<CodeHost, 'resolveRepo'>,
  projectId: string,
): Promise<string | null> {
  const owner = await store.projectOwner(projectId);
  const resolved = owner ? await host.resolveRepo(owner, projectId) : null;
  return resolved ?? (await store.getSync(projectId))?.repository ?? null;
}

/** Whose access it may be read with, the asker first. */
async function readersOf(projectId: string, askedBy: string | undefined): Promise<string[]> {
  const [owner, following] = await Promise.all([
    store.projectOwner(projectId),
    store.followers(projectId),
  ]);
  const users = [askedBy, owner, ...following.map(({ userId }) => userId)];
  return [...new Set(users.flatMap((user) => user ?? []))];
}

const MEMBER_ERRORS = new Set<HostCallError['kind']>(['no-access', 'forbidden', 'not-found']);

/** The repository as one member reads it, at the head of its default branch. */
interface OpenRepository {
  reader: FactoryRepoReader;
  branch: string;
  sha: string;
}

/** The first member who can read the repository, and the head of its default branch. */
async function openRepository(
  deps: SyncDeps,
  host: SyncHost,
  projectId: string,
  repo: string,
  askedBy: string | undefined,
): Promise<Result<OpenRepository, string>> {
  let refusal = 'No member who can start threads in this project can read its repository';
  for (const ownerId of await readersOf(projectId, askedBy)) {
    if (!(await deps.mayWork(ownerId, projectId))) continue;
    const reader = { repo, ownerId, projectId };
    const head = await host.defaultBranchHead(reader);
    if (head.isOk()) return ok({ reader, ...head.value });
    refusal = readFailure(head.error);
    if (!MEMBER_ERRORS.has(head.error.kind)) break;
  }
  return err(refusal);
}

function known(rows: readonly store.RepoAutomationRow[]) {
  const definitions = rows.map((row): KnownDefinition => ({
    rowId: row.id,
    definitionId: row.definitionId,
    path: row.path,
    version: row.definitionVersion,
    error: row.error,
    removed: row.removedAt !== null,
  }));
  const lastRead: LastRead = new Map(
    rows.flatMap((row) => {
      const sources = storedSources(row.sources);
      const usable = row.error === null && row.removedAt === null;
      // A definition an older build stored in another shape is read again.
      if (!usable || !sources || !row.definitionId || !storedDefinition(row.definition)) return [];
      return [[row.path, { id: row.definitionId, sources }]];
    }),
  );
  return { definitions, lastRead };
}

/** Store what the folder has at `sha`. False: another process took the reading. */
async function readFolder(
  deps: SyncDeps,
  host: SyncHost,
  sync: store.RepoSync,
  { reader, branch, sha }: OpenRepository,
): Promise<Result<boolean, string>> {
  const { projectId } = sync;
  const { definitions, lastRead } = known(await store.listDefinitions(projectId));
  const files = await readDefinitions(host, reader, sha, lastRead);
  if (files.isErr()) return err(readFailure(files.error));
  // Still ours: nothing a slower reading found is written over a newer one.
  if (!(await store.updateSync(sync, { repository: reader.repo, branch }))) return ok(false);
  const plan = planDefinitions(definitions, files.value);
  await store.writeDefinitions(projectId, plan, { commit: sha, now: iso(deps) });
  if (plan.writes.length + plan.removed.length + plan.dropped.length > 0) {
    log.info('Repository automations changed', {
      namespace: ns,
      projectId,
      written: plan.writes.length,
      invalid: plan.writes.filter((write) => write.error !== null).length,
      removed: plan.removed.length,
    });
  }
  return ok(true);
}

/** One reading, by the process that holds it. Err: why the repository was not read. */
async function read(
  deps: SyncDeps,
  sync: store.RepoSync,
  askedBy: string | undefined,
): Promise<Result<void, string>> {
  const { projectId } = sync;
  const host = deps.host();
  if (!host) return err('This deployment has no GitHub App connected');
  const repo = await repositoryOf(host, projectId);
  if (!repo) {
    return err(
      "The project's GitHub repository is not known yet: its owner's runner has to connect",
    );
  }
  const opened = await openRepository(deps, host, projectId, repo, askedBy);
  if (opened.isErr()) return err(opened.error);
  const { branch, sha } = opened.value;
  // Someone who asks gets the folder looked at even at the same commit.
  if (askedBy !== undefined || sync.commitSha !== sha || sync.repository !== repo) {
    const stored = await readFolder(deps, host, sync, opened.value);
    if (stored.isErr()) return err(stored.error);
    if (!stored.value) return ok(undefined);
  }
  await followDefinitions(deps, projectId);
  // Last: a reading that stopped before this one is done again.
  const done = { repository: repo, branch, commitSha: sha, checkedAt: iso(deps), error: null };
  await store.updateSync(sync, done);
  return ok(undefined);
}

/**
 * Read a project's automations now. `askedBy` is the member who asked; without
 * one it is read only when its time has come. False: another process is at it.
 */
export async function syncProject(
  deps: SyncDeps,
  projectId: string,
  askedBy?: string,
): Promise<boolean> {
  const at = {
    now: iso(deps),
    leaseUntil: iso(deps, LEASE_MS),
    nextCheckAt: iso(deps, SYNC_EVERY_MS),
  };
  const sync = await store.takeSync(projectId, at, askedBy === undefined);
  if (!sync) return false;
  let error: string | null = null;
  try {
    const done = await read(deps, sync, askedBy);
    if (done.isErr()) error = done.error;
  } catch (cause) {
    error = 'The repository could not be read';
    log.error('Repository automations could not be read', {
      namespace: ns,
      projectId,
      error: errorMessage(cause),
    });
  }
  await store.updateSync(sync, { leaseUntil: null, ...(error !== null && { error }) });
  return true;
}

/** Read every project whose time has come, one after the other. */
export async function syncDueProjects(deps: SyncDeps, signal?: AbortSignal): Promise<void> {
  if (!deps.host()) return;
  const due = await store.dueProjects(iso(deps), iso(deps, -ACTIVE_MS));
  for (const projectId of due) {
    if (signal?.aborted) return;
    await syncProject(deps, projectId);
  }
}

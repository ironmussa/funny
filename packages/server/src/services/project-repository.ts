/**
 * Project CRUD backed by the server's database.
 *
 * This handles the pure data operations for the runtime's project model
 * (local projects with git validation). The runtime's project-manager
 * adds filesystem/git validation on top of these operations.
 */

import { resolve } from 'path';

import { isGitRepoSync, isGitRepoRootSync, ensureWeaveConfigured } from '@funny/core/git';
import {
  validateProjectPathLexical,
  validateProjectRootContainment,
} from '@funny/core/git/path-validation';
import type { Project, ProjectUpdateFields } from '@funny/shared';
import { badRequest, notFound, conflict, internal, type DomainError } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { DEFAULT_FOLLOW_UP_MODE, isRetiredProvider } from '@funny/shared/models';
import { eq, and, asc, inArray, notInArray, sql } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { ok, err, type Result } from 'neverthrow';
import { z } from 'zod';

import { db, dbAll, dbGet, dbRun } from '../db/index.js';
import * as schema from '../db/schema.js';
import { normalizeRunnerPath } from '../lib/runner-path.js';
import { giveDefaultRunner } from './runner-scope.js';

type ProjectRow = typeof schema.projects.$inferSelect;

// ── Security HI-3: project-path sanity check ─────────────────
//
// `createProject` previously accepted any absolute path provided it was a
// git repo on the server's filesystem. On single-node deployments
// (server + runner on the same host — the default `bun run dev` setup) that
// let any authenticated user register `/var/lib/<service>/.git`, system
// repos, or another user's tree as their project. Once registered, the
// path becomes the trusted scope for `requireProjectPath`, granting
// file/index/search/agent-spawn access across the host.
//
// The validation lives in `@funny/core/git` (path-validation.ts) so both the
// server (single-node) AND the runner (team mode) share one source of truth:
//   - lexical guards (traversal, leading-`-`, system prefixes) always apply;
//   - filesystem containment to `$HOME`/`FUNNY_PROJECT_ROOT` must run on the
//     host that owns the files. In team mode the path lives on the runner, so
//     the server delegates creation to the runner (see routes/projects.ts),
//     which validates against ITS $HOME and persists back via the data channel
//     with `skipFsCheck=true` — the server then skips the containment check
//     (it would always fail against the unrelated server $HOME).

/**
 * Returns null when the path is acceptable as a project root, or a
 * DomainError describing why it was rejected.
 */
/**
 * The path to store. One the runner already verified (`onRunner`) lives on the
 * runner, whose OS may not be this server's: it is read in its own flavor
 * rather than with this host's `resolve`.
 */
function projectPath(rawPath: string, onRunner: boolean): string {
  return (onRunner && normalizeRunnerPath(rawPath)) || resolve(rawPath);
}

function validateProjectPath(rawPath: string, skipFsCheck: boolean): DomainError | null {
  const lexical = validateProjectPathLexical(rawPath);
  if (lexical.isErr()) return lexical.error;
  if (skipFsCheck) return null;
  const containment = validateProjectRootContainment(rawPath);
  return containment.isErr() ? containment.error : null;
}

/** Optional project settings stored as-is; absent (null) means "not set". */
const OPTIONAL_FIELDS = [
  'color',
  'defaultProvider',
  'defaultModel',
  'defaultEffort',
  'defaultMode',
  'defaultPermissionMode',
  'defaultBranch',
  'systemPrompt',
  'launcherUrl',
] as const;

/** 0/1 columns carried only when on. */
const ON_FLAGS = ['closed', 'fastMode'] as const;

/** A project being mapped from its row: each field holds its column's value or the API's. */
type ProjectDraft = {
  [K in keyof ProjectRow | keyof Project]?:
    | (K extends keyof ProjectRow ? ProjectRow[K] : never)
    | (K extends keyof Project ? Project[K] : never);
};

const AGENT_DEFAULTS: ReadonlySet<string> = new Set([
  'defaultProvider',
  'defaultModel',
  'defaultEffort',
]);

/**
 * The optional settings to read of a row. A default on a provider funny no
 * longer has is left out: new threads take funny's default.
 */
function storedFields(row: ProjectRow) {
  if (!row.defaultProvider || !isRetiredProvider(row.defaultProvider)) return OPTIONAL_FIELDS;
  return OPTIONAL_FIELDS.filter((field) => !AGENT_DEFAULTS.has(field));
}

function toProject(row: ProjectRow): Project {
  const project: ProjectDraft = { ...row };
  // The column stays for older data; agent templates are gone.
  delete project.defaultAgentTemplateId;
  for (const field of [
    ...OPTIONAL_FIELDS,
    ...ON_FLAGS,
    'urls',
    'followUpMode',
    'redirectChecks',
  ] as const) {
    delete project[field];
  }
  for (const field of storedFields(row)) if (row[field] != null) project[field] = row[field];
  for (const flag of ON_FLAGS) if (row[flag]) project[flag] = true;
  // On by default: only an explicit off is carried.
  const redirectChecks = row.redirectChecks;
  if (redirectChecks != null && !redirectChecks) project.redirectChecks = false;
  if (row.followUpMode && row.followUpMode !== DEFAULT_FOLLOW_UP_MODE) {
    project.followUpMode = row.followUpMode;
  }
  if (row.urls != null) {
    const urls = parseStoredJson(z.array(z.string()), row.urls, 'project urls');
    if (urls.ok) project.urls = urls.value;
  }
  // SAFETY: `project` is built from a DB row with optional fields
  // selectively restored above — structurally a Project (its enum-like
  // settings are the stored strings, as before).
  return project as Project;
}

export async function listProjects(userId: string): Promise<Project[]> {
  // Always owner-scoped. An empty userId lists NOTHING — it used to mean "all
  // projects", which let a runner-originated request without a userId read
  // every tenant's projects (audit C4).
  if (!userId) return [];
  const query = db
    .select()
    .from(schema.projects)
    .where(eq(schema.projects.userId, userId))
    .orderBy(asc(schema.projects.sortOrder), asc(schema.projects.createdAt));
  return (await dbAll(query)).map(toProject);
}

export async function listProjectsByOrg(orgId: string): Promise<Project[]> {
  const teamProjectRows = await dbAll(
    db
      .select({ projectId: schema.teamProjects.projectId })
      .from(schema.teamProjects)
      .where(eq(schema.teamProjects.teamId, orgId)),
  );

  if (teamProjectRows.length === 0) return [];

  const projectIds = teamProjectRows.map((r: any) => r.projectId);
  return (
    await dbAll(
      db
        .select()
        .from(schema.projects)
        .where(inArray(schema.projects.id, projectIds))
        .orderBy(asc(schema.projects.sortOrder), asc(schema.projects.createdAt)),
    )
  ).map(toProject);
}

/**
 * List projects the user can access as a direct collaborator (project_members),
 * each annotated with the member's configured local working path. Includes
 * projects the user owns when they have a member row (owners are seeded as
 * `admin` members on creation) — callers that only want *shared* projects
 * should filter out rows where `project.userId === userId`.
 */
export async function listMemberProjects(
  userId: string,
): Promise<Array<Project & { localPath: string | null; memberRole: string }>> {
  const rows = await dbAll(
    db
      .select({
        project: schema.projects,
        localPath: schema.projectMembers.localPath,
        role: schema.projectMembers.role,
      })
      .from(schema.projectMembers)
      .innerJoin(schema.projects, eq(schema.projects.id, schema.projectMembers.projectId))
      .where(eq(schema.projectMembers.userId, userId))
      .orderBy(asc(schema.projects.sortOrder), asc(schema.projects.createdAt)),
  );
  return rows.map((r: any) => ({
    ...toProject(r.project),
    localPath: r.localPath ?? null,
    // SAFETY: the select above projects project_members.role, a NOT NULL text column.
    memberRole: (r.role as string) ?? 'member',
  }));
}

export async function getProject(id: string): Promise<Project | undefined> {
  const row = await dbGet(db.select().from(schema.projects).where(eq(schema.projects.id, id)));
  return row ? toProject(row) : undefined;
}

/** Return IDs of all projects associated with any organization. */
export async function getOrgProjectIds(): Promise<string[]> {
  const rows = await dbAll(
    db.select({ projectId: schema.teamProjects.projectId }).from(schema.teamProjects),
  );
  return rows.map((r: any) => r.projectId);
}

export async function projectNameExists(
  name: string,
  userId: string,
  orgId?: string | null,
): Promise<boolean> {
  if (orgId) {
    const orgProjects = await listProjectsByOrg(orgId);
    return orgProjects.some((p) => p.name === name);
  }

  // For personal projects, exclude projects that belong to any organization
  const orgIds = await getOrgProjectIds();
  const conditions = [eq(schema.projects.name, name), eq(schema.projects.userId, userId)];
  if (orgIds.length > 0) conditions.push(notInArray(schema.projects.id, orgIds));

  const existing = await dbGet(
    db
      .select()
      .from(schema.projects)
      .where(and(...conditions)),
  );
  return !!existing;
}

export async function createProject(
  name: string,
  rawPath: string,
  userId: string,
  orgId?: string | null,
  /** Skip filesystem checks (git repo validation). Use when the caller already verified the path (e.g. runner after clone). */
  skipFsCheck?: boolean,
): Promise<Result<Project, DomainError>> {
  // Security HI-3: layered path validation (see `validateProjectPath`).
  // Catches `/etc`, `/var/*`, Windows system dirs, symlink escapes from $HOME,
  // and leading-`-` flag-injection candidates before touching the filesystem.
  const pathErr = validateProjectPath(rawPath, skipFsCheck ?? false);
  if (pathErr) return err(pathErr);
  const path = projectPath(rawPath, skipFsCheck ?? false);

  if (!skipFsCheck) {
    if (!isGitRepoSync(path)) {
      return err(badRequest(`Not a git repository: ${path}`));
    }
    if (!isGitRepoRootSync(path)) {
      return err(
        badRequest(
          `Path is nested inside another git repository (not the repo root): ${path}. Run "git init" in this directory, or pick the repo's actual root.`,
        ),
      );
    }
  }

  if (orgId) {
    const orgProjects = await listProjectsByOrg(orgId);
    if (orgProjects.some((p) => p.path === path)) {
      return err(conflict(`A project with this path already exists: ${path}`));
    }
    if (orgProjects.some((p) => p.name === name)) {
      return err(conflict(`A project with this name already exists: ${name}`));
    }
  } else {
    // For personal projects, exclude projects that belong to any organization
    const orgIds = await getOrgProjectIds();

    const pathConditions = [eq(schema.projects.path, path), eq(schema.projects.userId, userId)];
    if (orgIds.length > 0) pathConditions.push(notInArray(schema.projects.id, orgIds));

    const existingPath = await dbGet(
      db
        .select()
        .from(schema.projects)
        .where(and(...pathConditions)),
    );
    if (existingPath) {
      return err(conflict(`A project with this path already exists: ${path}`));
    }

    const nameConditions = [eq(schema.projects.name, name), eq(schema.projects.userId, userId)];
    if (orgIds.length > 0) nameConditions.push(notInArray(schema.projects.id, orgIds));

    const existingName = await dbGet(
      db
        .select()
        .from(schema.projects)
        .where(and(...nameConditions)),
    );
    if (existingName) {
      return err(conflict(`A project with this name already exists: ${name}`));
    }
  }

  const countResult = await dbGet(
    db
      .select({ count: sql<number>`COUNT(*)` })
      .from(schema.projects)
      .where(eq(schema.projects.userId, userId)),
  );
  const projectCount = countResult?.count ?? 0;

  const PALETTE = [
    '#7CB9E8',
    '#F4A4A4',
    '#A8D5A2',
    '#F9D98C',
    '#C3A6E0',
    '#F2A6C8',
    '#89D4CF',
    '#F9B97C',
  ];
  const autoColor = PALETTE[projectCount % PALETTE.length];

  const project: Project = {
    id: nanoid(),
    name,
    path,
    userId,
    color: autoColor,
    sortOrder: projectCount,
    createdAt: new Date().toISOString(),
  };

  const projectRow: typeof schema.projects.$inferInsert = {
    id: project.id,
    name: project.name,
    path: project.path,
    color: project.color ?? null,
    userId: project.userId,
    sortOrder: project.sortOrder,
    createdAt: project.createdAt,
  };

  await dbRun(db.insert(schema.projects).values(projectRow));

  // Seed the owner as an `admin` project member so the collaborator model has a
  // single source of truth for membership (owner can manage members, appears in
  // the member list, and `listMemberProjects` stays consistent). The owner's
  // localPath stays null — they use the project's canonical `path` directly.
  await dbRun(
    db.insert(schema.projectMembers).values({
      projectId: project.id,
      userId,
      role: 'admin',
      joinedAt: project.createdAt,
    }),
  );
  await giveDefaultRunner(project.id, userId);

  void ensureWeaveConfigured(project.path);

  // Auto-create a default pipeline
  const { createPipeline: createPipelineFn } = await import('./pipeline-repository.js');
  void createPipelineFn({
    projectId: project.id,
    userId,
    name: 'Default Pipeline',
  });

  return ok(project);
}

/** Boolean settings stored as 0/1. */
const UPDATABLE_FLAGS = [...ON_FLAGS, 'redirectChecks'] as const;

/** Columns a project update may set. */
type ProjectColumnUpdates = Partial<typeof schema.projects.$inferInsert>;

/** Settings a PATCH writes as given (`null` clears the optional ones). */
function settingColumns(fields: ProjectUpdateFields): ProjectColumnUpdates {
  const columns: ProjectColumnUpdates = {};
  if (fields.name !== undefined) columns.name = fields.name;
  if (fields.followUpMode !== undefined) columns.followUpMode = fields.followUpMode;
  for (const field of OPTIONAL_FIELDS) {
    if (fields[field] !== undefined) columns[field] = fields[field];
  }
  return columns;
}

/** The columns a PATCH changes: only the fields it names. */
function projectUpdateData(
  fields: ProjectUpdateFields,
  resolvedPath: string | undefined,
): ProjectColumnUpdates {
  const updateData = settingColumns(fields);
  for (const flag of UPDATABLE_FLAGS) {
    if (fields[flag] !== undefined) updateData[flag] = fields[flag] ? 1 : 0;
  }
  if (resolvedPath !== undefined) updateData.path = resolvedPath;
  if (fields.urls !== undefined) updateData.urls = fields.urls ? JSON.stringify(fields.urls) : null;
  return updateData;
}

export async function updateProject(
  id: string,
  fields: ProjectUpdateFields,
): Promise<Result<Project, DomainError>> {
  const project = await dbGet(db.select().from(schema.projects).where(eq(schema.projects.id, id)));
  if (!project) {
    return err(notFound('Project not found'));
  }

  if (fields.name !== undefined) {
    const existingName = await dbGet(
      db.select().from(schema.projects).where(eq(schema.projects.name, fields.name)),
    );
    if (existingName && existingName.id !== id) {
      return err(conflict(`A project with this name already exists: ${fields.name}`));
    }
  }

  let resolvedPath: string | undefined;
  if (fields.path !== undefined) {
    // Security HI-3: mirror createProject's containment check on update too,
    // so a user can't bypass the rule by creating a benign project and then
    // PATCHing the path.
    const pathErr = validateProjectPath(fields.path, false);
    if (pathErr) return err(pathErr);
    resolvedPath = resolve(fields.path);
    if (!isGitRepoSync(resolvedPath)) {
      return err(badRequest(`Not a git repository: ${resolvedPath}`));
    }
    if (!isGitRepoRootSync(resolvedPath)) {
      return err(
        badRequest(
          `Path is nested inside another git repository (not the repo root): ${resolvedPath}. Run "git init" in this directory, or pick the repo's actual root.`,
        ),
      );
    }
    const existingPath = await dbGet(
      db
        .select()
        .from(schema.projects)
        .where(
          and(eq(schema.projects.path, resolvedPath), eq(schema.projects.userId, project.userId)),
        ),
    );
    if (existingPath && existingPath.id !== id) {
      return err(conflict(`A project with this path already exists: ${resolvedPath}`));
    }
  }

  const updateData = projectUpdateData(fields, resolvedPath);

  await dbRun(db.update(schema.projects).set(updateData).where(eq(schema.projects.id, id)));
  return ok(toProject({ ...project, ...updateData }));
}

export async function addProjectToOrg(projectId: string, orgId: string): Promise<void> {
  await dbRun(
    db.insert(schema.teamProjects).values({
      teamId: orgId,
      projectId,
      createdAt: new Date().toISOString(),
    }),
  );
}

export async function deleteProject(id: string): Promise<void> {
  // Purge unified grants for the project AND its threads BEFORE the cascade —
  // resource_grants is polymorphic and does NOT cascade (unified-rbac-grants).
  // Thread grants must go now, while the threads still exist for the subquery.
  await dbRun(
    db
      .delete(schema.resourceGrants)
      .where(
        and(
          eq(schema.resourceGrants.resourceType, 'thread'),
          inArray(
            schema.resourceGrants.resourceId,
            db
              .select({ id: schema.threads.id })
              .from(schema.threads)
              .where(eq(schema.threads.projectId, id)),
          ),
        ),
      ),
  );
  await dbRun(
    db
      .delete(schema.resourceGrants)
      .where(
        and(
          eq(schema.resourceGrants.resourceType, 'project'),
          eq(schema.resourceGrants.resourceId, id),
        ),
      ),
  );
  await dbRun(db.delete(schema.projects).where(eq(schema.projects.id, id)));
}

/** Where the user works on the project. Says nothing about their access to it. */
export async function getMemberLocalPath(
  projectId: string,
  userId: string,
): Promise<string | null> {
  const row = await dbGet<{ localPath: string | null }>(
    db
      .select({ localPath: schema.projectMembers.localPath })
      .from(schema.projectMembers)
      .where(
        and(
          eq(schema.projectMembers.projectId, projectId),
          eq(schema.projectMembers.userId, userId),
        ),
      ),
  );
  if (row?.localPath) return row.localPath;
  const inherited = await dbGet<{ localPath: string }>(
    db
      .select({ localPath: schema.projectLocalPaths.localPath })
      .from(schema.projectLocalPaths)
      .where(
        and(
          eq(schema.projectLocalPaths.projectId, projectId),
          eq(schema.projectLocalPaths.userId, userId),
        ),
      ),
  );
  return inherited?.localPath ?? null;
}

export async function resolveProjectPath(
  projectId: string,
  userId: string,
): Promise<Result<string, DomainError>> {
  const project = await getProject(projectId);
  if (!project) return err(notFound('Project not found'));

  if (project.userId === userId) return ok(project.path);

  const localPath = await getMemberLocalPath(projectId, userId);
  if (!localPath) {
    return err(
      badRequest(
        'Local directory not configured. Please set your working directory for this project first.',
      ),
    );
  }

  return ok(localPath);
}

export async function reorderProjects(
  userId: string,
  projectIds: string[],
): Promise<Result<void, DomainError>> {
  try {
    await db.transaction(async (tx) => {
      for (let i = 0; i < projectIds.length; i++) {
        await dbRun(
          tx
            .update(schema.projects)
            .set({ sortOrder: i })
            .where(and(eq(schema.projects.id, projectIds[i]), eq(schema.projects.userId, userId))),
        );
      }
    });
    return ok(undefined);
  } catch (e) {
    return err(internal(`Failed to reorder projects: ${e}`));
  }
}

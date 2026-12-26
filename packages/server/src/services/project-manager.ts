/**
 * Project management service for the central server.
 * Source of truth for team projects and memberships.
 */

import { projectRoleToRole } from '@funny/shared/auth/roles';
import { user } from '@funny/shared/db/schema-sqlite';
import { eq, and, inArray } from 'drizzle-orm';

import { db } from '../db/index.js';
import { repos } from '../db/repos.js';
import { mcpConnections, projectLocalPaths, projectMembers, projectSecrets } from '../db/schema.js';
import { log } from '../lib/logger.js';

// unified-rbac-grants Phase 4: dual-write membership into `resource_grants`
// (project rows) alongside `project_members`, so new memberships populate the
// unified table immediately. Reads stay on `project_members` (still
// authoritative for role + localPath shape) — cutover happens after backfill.
const grants = repos.grants();

// ── Types ────────────────────────────────────────────────

export interface ProjectMember {
  projectId: string;
  userId: string;
  role: string;
  localPath: string | null;
  joinedAt: string;
}

/** A project member joined with their display fields (for the Collaborators UI). */
export interface ProjectMemberWithUser extends ProjectMember {
  user: { name: string; username: string | null; email: string } | null;
}

// ── Membership ───────────────────────────────────────────

export async function addMember(
  projectId: string,
  userId: string,
  role: string = 'member',
): Promise<ProjectMember> {
  const now = new Date().toISOString();

  // Upsert: insert or update role on conflict
  await db
    .insert(projectMembers)
    .values({ projectId, userId, role, joinedAt: now })
    .onConflictDoUpdate({
      target: [projectMembers.projectId, projectMembers.userId],
      set: { role },
    });

  // Dual-write the unified grant (project row).
  await grants.upsertGrant({
    subjectId: userId,
    resourceType: 'project',
    resourceId: projectId,
    role: projectRoleToRole(role),
    grantedBy: userId, // best-effort; route-level actor wiring lands in Phase 7
  });

  log.info('Member added to project', { namespace: 'project', projectId, userId, role });

  return { projectId, userId, role, localPath: null, joinedAt: now };
}

export async function removeMember(projectId: string, userId: string): Promise<void> {
  await db
    .delete(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)));
  await grants.deleteGrant(userId, 'project', projectId);
  // Their personal project secrets would never be delivered again; they should
  // not outlive the membership either (project-secrets).
  await db
    .delete(projectSecrets)
    .where(
      and(
        eq(projectSecrets.projectId, projectId),
        eq(projectSecrets.scope, 'user'),
        eq(projectSecrets.userId, userId),
      ),
    );
  // Their sign-ins to the project's MCP servers, for the same reason.
  await db
    .delete(mcpConnections)
    .where(and(eq(mcpConnections.projectId, projectId), eq(mcpConnections.userId, userId)));
  log.info('Member removed from project', { namespace: 'project', projectId, userId });
}

export async function listMembers(projectId: string): Promise<ProjectMember[]> {
  return await db.select().from(projectMembers).where(eq(projectMembers.projectId, projectId));
}

/** Like {@link listMembers} but joins each member with their display fields. */
export async function listMembersWithUsers(projectId: string): Promise<ProjectMemberWithUser[]> {
  const members = await listMembers(projectId);
  if (members.length === 0) return [];

  const ids = members.map((m) => m.userId);
  const users = await db
    .select({ id: user.id, name: user.name, username: user.username, email: user.email })
    .from(user)
    .where(inArray(user.id, ids));
  const byId = new Map(users.map((u) => [u.id, u]));

  return members.map((m) => {
    const u = byId.get(m.userId);
    return { ...m, user: u ? { name: u.name, username: u.username, email: u.email } : null };
  });
}

export async function isProjectMember(projectId: string, userId: string): Promise<boolean> {
  // Expand phase: reads stay on `project_members` (authoritative). Reads switch
  // to `resource_grants` at cutover (Phase 8), after grant-cleanup-on-delete
  // lands — project grant rows are polymorphic and don't cascade on project
  // delete. Dual-write keeps the two in lockstep meanwhile.
  const rows = await db
    .select({ userId: projectMembers.userId })
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)));
  return rows.length > 0;
}

/**
 * Set the local path for a user on a project they can read.
 *
 * On a `project_members` row only its `localPath` changes, never the role. A
 * user without one (an organization member, whose access is inherited) gets a
 * `project_local_paths` row, which is no access: it must not outlive the
 * organization's share or their membership in it.
 */
export async function setMemberLocalPath(
  projectId: string,
  userId: string,
  localPath: string,
): Promise<void> {
  const updated = await db
    .update(projectMembers)
    .set({ localPath })
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)))
    .returning({ userId: projectMembers.userId });
  if (updated.length > 0) return;
  await db
    .insert(projectLocalPaths)
    .values({ projectId, userId, localPath })
    .onConflictDoUpdate({
      target: [projectLocalPaths.projectId, projectLocalPaths.userId],
      set: { localPath },
    });
}

export { getMemberLocalPath } from './project-repository.js';

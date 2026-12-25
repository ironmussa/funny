import type { Project } from '@funny/shared';
import { eq } from '@tanstack/db';
import { useLiveQuery } from '@tanstack/react-db';
import { useMemo } from 'react';

import { remoteUrlToBrowseUrl } from '@/lib/git-remote-url';

import { useDataLayer, useDataQuery } from '../hooks';
import { liveQueryKey } from '../live-query-key';
import { projectBranchesQuery } from './branches';
import { projectRemoteUrlQuery } from './remote';
import { projectRoleQuery, roleAllows } from './role';
import { compareProjects, getProjectsData } from './store';
import { projectWorktreeBranchesQuery } from './worktrees';

/**
 * React read API for projects: live queries over the session's projects
 * collection. Rows are plain `Project`s; unchanged rows keep their reference.
 */

const NO_PROJECTS: Project[] = [];

/** Every project of the session, in list order. */
export function useProjects(): Project[] {
  const data = getProjectsData(useDataLayer());
  const { data: rows } = useLiveQuery({
    queryKey: liveQueryKey('projects:useProjects', data.collection),
    query: (q) => q.from({ project: data.collection }),
  });
  return useMemo(() => {
    if (!rows || rows.length === 0) return NO_PROJECTS;
    return rows.map((row) => data.fromRow(row)).sort(compareProjects(data));
  }, [rows, data]);
}

export function useProjectById(projectId: string | null | undefined): Project | undefined {
  const data = getProjectsData(useDataLayer());
  const id = projectId ?? '';
  const { data: rows } = useLiveQuery({
    queryKey: liveQueryKey('projects:useProjectById', data.collection, id),
    query: (q) => q.from({ project: data.collection }).where(({ project }) => eq(project.id, id)),
  });
  const row = rows?.[0];
  return useMemo(() => (row ? data.fromRow(row) : undefined), [row, data]);
}

/**
 * The project's checked-out branch, from the shared branch listing. Observes
 * the cache only: the listing is fetched where the project is selected or
 * expanded (`project-store.fetchBranch`), so mounting a reader adds no request.
 */
export function useProjectCurrentBranch(projectId: string | null | undefined): string | undefined {
  const { data } = useDataQuery({ ...projectBranchesQuery(projectId ?? ''), enabled: false });
  return projectId ? (data?.currentBranch ?? undefined) : undefined;
}

/** The project's default branch from the shared listing, fetched while `enabled`. */
export function useProjectDefaultBranch(
  projectId: string | null | undefined,
  enabled: boolean,
): string | null {
  const { data } = useDataQuery({
    ...projectBranchesQuery(projectId ?? ''),
    enabled: enabled && !!projectId,
  });
  return projectId ? (data?.defaultBranch ?? null) : null;
}

const NO_BRANCHES: string[] = [];

/**
 * Every branch of the project, local first, then the remote ones not already
 * listed (without their `origin/` prefix), for branch pickers. Fetched while
 * `enabled`, from the shared listing.
 */
export function useProjectBranchNames(
  projectId: string | null | undefined,
  enabled: boolean,
): string[] {
  const { data } = useDataQuery({
    ...projectBranchesQuery(projectId ?? ''),
    enabled: enabled && !!projectId,
  });
  return useMemo(() => {
    if (!data) return NO_BRANCHES;
    const names = new Set(data.branches);
    for (const remote of data.remoteBranches) names.add(remote.replace(/^origin\//, ''));
    return [...names];
  }, [data]);
}

const NO_WORKTREE_BRANCHES: ReadonlySet<string> = new Set();

/**
 * The project's branches checked out in a linked worktree, so a branch picker
 * can show them with a worktree icon. Fetched while `enabled`; empty until
 * loaded or when the listing fails.
 */
export function useProjectWorktreeBranches(
  projectId: string | null | undefined,
  enabled = true,
): ReadonlySet<string> {
  const { data } = useDataQuery({
    ...projectWorktreeBranchesQuery(projectId ?? ''),
    enabled: enabled && !!projectId,
  });
  return projectId && data ? data : NO_WORKTREE_BRANCHES;
}

/** The project's origin remote; `undefined` while it loads, `null` without one. */
export function useProjectRemoteUrl(
  projectId: string | null | undefined,
): string | null | undefined {
  const { data } = useDataQuery({
    ...projectRemoteUrlQuery(projectId ?? ''),
    enabled: !!projectId,
  });
  return projectId ? data : undefined;
}

/**
 * The project's repository on GitHub (`https://github.com/owner/repo`), from
 * its origin remote; `undefined` while it loads, without a remote, or for a
 * remote that is not on GitHub.
 */
export function useProjectGitHubRepoUrl(projectId: string | null | undefined): string | undefined {
  const remoteUrl = useProjectRemoteUrl(projectId);
  const browseUrl = remoteUrl ? remoteUrlToBrowseUrl(remoteUrl) : null;
  return browseUrl && /^https:\/\/(www\.)?github\.com\//i.test(browseUrl) ? browseUrl : undefined;
}

/**
 * Whether the caller may start threads on the project (`steer`): hides the
 * per-user runtime and factory controls from a viewer, whose saves the server
 * refuses. While the role loads, the controls show (the server still decides).
 */
export function useCanSteerProject(projectId: string): boolean {
  return roleAllows(useDataQuery(projectRoleQuery(projectId)).data, 'steer');
}

/**
 * Whether the caller administers the project (`manage`): enables the controls
 * of what the project's members share, such as its shared secrets. While the
 * role loads, the controls show (the server still decides).
 */
export function useCanManageProject(projectId: string): boolean {
  return roleAllows(useDataQuery(projectRoleQuery(projectId)).data, 'manage');
}

/** Whether the user may delete this project (its owner), as the server's `delete` capability. */
export function useCanDeleteProject(projectId: string): boolean {
  return roleAllows(useDataQuery(projectRoleQuery(projectId)).data, 'delete');
}

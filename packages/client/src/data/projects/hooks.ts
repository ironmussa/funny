import type { Project } from '@funny/shared';
import { useMemo, useSyncExternalStore } from 'react';

import { remoteUrlToBrowseUrl } from '@/lib/git-remote-url';

import { projectRemoteUrlQuery, publishOrgsQuery } from '../git/remote';
import { useDataLayer, useDataQueries, useDataQuery } from '../hooks';
import { projectBranchesQuery } from './branches';
import { projectsSource } from './list-snapshot';
import { projectRoleQuery, roleAllows } from './role';
import { getProjectsData } from './store';
import { linkedWorktreeBranches, projectWorktreesQuery } from './worktrees';

/**
 * React read API for projects: reads of the session's projects
 * collection. Rows are plain `Project`s; unchanged rows keep their reference.
 */

/** Every project of the session, in list order. */
export function useProjects(): Project[] {
  const source = projectsSource(getProjectsData(useDataLayer()));
  return useSyncExternalStore(source.subscribe, () => source.read().list);
}

export function useProjectById(projectId: string | null | undefined): Project | undefined {
  const source = projectsSource(getProjectsData(useDataLayer()));
  return useSyncExternalStore(source.subscribe, () => source.read().byId.get(projectId ?? ''));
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

/** The project's checkouts, from the shared listing. Fetched while `enabled`. */
export function useProjectWorktrees(projectId: string | null | undefined, enabled = true) {
  return useDataQuery({
    ...projectWorktreesQuery(projectId ?? ''),
    enabled: enabled && !!projectId,
  });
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
  const { data } = useProjectWorktrees(projectId, enabled);
  return useMemo(() => (data ? linkedWorktreeBranches(data) : NO_WORKTREE_BRANCHES), [data]);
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
 * The project's remote for a view that waits for it: `remoteUrl` as above, why
 * the last check failed, and a way to check again (`undefined` meanwhile).
 */
export function useProjectRemoteCheck(projectId: string, enabled: boolean) {
  const { data, error, isFetching, refetch } = useDataQuery({
    ...projectRemoteUrlQuery(projectId),
    enabled,
  });
  const checking = isFetching && !data;
  return {
    // One already read stands, even when reading it again fails.
    remoteUrl: data || (checking || error ? undefined : data),
    error: checking ? undefined : error?.message,
    checkAgain: () => void refetch(),
  };
}

/** The GitHub organizations the project can be published to, asked for while `enabled`. */
export function usePublishOrgs(projectId: string, enabled: boolean) {
  const { data, isLoading } = useDataQuery({ ...publishOrgsQuery(projectId), enabled });
  return { orgs: data ?? NO_BRANCHES, loading: isLoading };
}

/**
 * The project's repository on GitHub (`https://github.com/owner/repo`), from
 * its origin remote; `undefined` while it loads, without a remote, or for a
 * remote that is not on GitHub.
 */
export function useProjectGitHubRepoUrl(projectId: string | null | undefined): string | undefined {
  const remoteUrl = useProjectRemoteUrl(projectId);
  return gitHubRepoUrl(remoteUrl);
}

function gitHubRepoUrl(remoteUrl: string | null | undefined): string | undefined {
  const browseUrl = remoteUrl ? remoteUrlToBrowseUrl(remoteUrl) : null;
  return browseUrl && /^https:\/\/(www\.)?github\.com\//i.test(browseUrl) ? browseUrl : undefined;
}

/**
 * One project per GitHub repository among `projectIds` (the first that has it),
 * so a figure of the repository is asked for and counted once. Projects
 * without a GitHub remote, or whose remote still loads, are left out.
 */
export function useGitHubRepoProjectIds(projectIds: readonly string[]): string[] {
  const remotes = useDataQueries(projectIds.map(projectRemoteUrlQuery));
  const byRepo = new Map<string, string>();
  projectIds.forEach((projectId, i) => {
    const repo = gitHubRepoUrl(remotes[i]?.data)?.toLowerCase();
    if (repo && !byRepo.has(repo)) byRepo.set(repo, projectId);
  });
  return [...byRepo.values()];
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

import { useDataQuery } from '../hooks';
import { githubAppAccountsQuery, githubConnectionQuery } from './queries';

/** The caller's next step to connect GitHub, for a project's repository or the account alone. */
export function useGithubConnection(projectId?: string, enabled = true) {
  return useDataQuery({ ...githubConnectionQuery(projectId), enabled });
}

/** The accounts an admin can create the App under. */
export function useGithubAppAccounts(projectId?: string) {
  return useDataQuery(githubAppAccountsQuery(projectId));
}

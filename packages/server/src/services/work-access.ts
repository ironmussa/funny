/**
 * @domain subdomain: Authorization
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 *
 * Whether the server may start work for a user with no request of theirs: an
 * automation's schedule, the issue factory's tick. A session or a token was
 * checked for a request; here nothing was, so the account is asked too. A
 * removed user still owns their projects, and a banned one keeps every role.
 */
import { projectRole } from '../lib/server-authorizer.js';
import { decideProjectAccess } from '../middleware/project-access.js';
import { isActiveAccount } from './account-state.js';

export async function mayStartWork(userId: string, projectId: string): Promise<boolean> {
  return (
    (await isActiveAccount(userId)) &&
    (await decideProjectAccess(projectRole, 'steer', projectId, userId)) === null
  );
}

import { failure, type ApiFailure } from '@funny/api';
import { err, ok, type Result } from 'neverthrow';

import { authorizer, projectRole } from '../../lib/server-authorizer.js';
import { decideProjectAccess } from '../../middleware/project-access.js';

/**
 * An automation starts threads in the project as its creator, so it needs what
 * starting one needs: `steer`. 404 without a role, 403 for a role without it.
 */
export async function requireSteerableProject(
  userId: string,
  projectId: string,
): Promise<Result<void, ApiFailure>> {
  const refused = await decideProjectAccess(projectRole, 'steer', projectId, userId);
  return refused ? err(failure(refused.status, refused.message)) : ok(undefined);
}

/**
 * A resource that reads a project with its creator's identity (a pipeline
 * review) requires that the creator can see that project, with the same 404 as
 * a missing project.
 */
export async function requireVisibleProject(
  userId: string,
  projectId: string,
): Promise<Result<void, ApiFailure>> {
  return (await authorizer.authorize(userId, 'project', projectId, 'view'))
    ? ok(undefined)
    : err(failure(404, 'Project not found'));
}

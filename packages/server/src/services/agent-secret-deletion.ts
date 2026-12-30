/**
 * @domain subdomain: Projects
 * @domain subdomain-type: supporting
 * @domain type: application-service
 * @domain layer: application
 *
 * An agent asks its thread's owner to delete a project secret
 * (`funny_delete_secret`, data operation `data:request_secret_deletion`).
 * Nothing is deleted here: the request shows the owner a card, and only their
 * browser session approves it (`secret-requests/`, `approveDeletion`).
 *
 * Whether the thread may ask is the server's decision, from the stored rows: it
 * must pass the owner tools' rule as a write (`ownerToolAccess`: no sandbox,
 * read-only, scratch or factory thread, none shared for steering), no
 * automation may be in its line, and the owner must be able to delete the
 * secret: `manage` for a shared one, `steer` for their own.
 *
 * The request names the scope, and a secret of that name in the other scope is
 * reported, never put on the card instead: a shared secret is every member's.
 */
import { errorMessage } from '@funny/shared/errors';
import type { ProjectSecretScope } from '@funny/shared/project-secrets';
import { err, ok, type Result } from 'neverthrow';

import { log } from '../lib/logger.js';
import {
  loadThreadRow,
  ownerToolAccess,
  type OwnerToolWords,
  type ToolThread,
} from './factory/engine/index.js';
import { projectAccessAllows } from './project-access.js';
import { projectSecretsService, type ProjectSecretsService } from './project-secrets.js';
import { sandboxThreadOfRunner } from './runner-scope.js';
import {
  secretRequests,
  type SecretRequestError,
  type SecretRequestsService,
} from './secret-requests/index.js';
import { lineHasSteerShare } from './thread-lineage.js';

const DELETE_SECRET_WORDS: OwnerToolWords = {
  tools: 'The secret deletion tool',
  factoryThread: "A thread the factory started cannot ask to delete the project's secrets.",
  steerShared:
    'This thread is shared for steering, so its agent cannot ask to delete secrets. Use the project settings.',
};

interface DeleteSecretRequest {
  threadId: string;
  runnerId: string;
  /** The asking runner's owner, from the runner's session. */
  runnerOwnerId: string;
  name: string;
  scope: string;
  /** Why, as the owner reads it on the card. */
  reason: string;
}

interface DeletionRequested {
  /** The request the owner's card shows. */
  id: string;
  name: string;
  scope: ProjectSecretScope;
  /** The other scope has a secret of this name too, which stays. */
  otherScopeRemains: boolean;
}

interface DeleteSecretError {
  kind: SecretRequestError['kind'];
  message: string;
}

interface AgentSecretDeletionDeps {
  loadThread: (threadId: string) => Promise<ToolThread | null>;
  sandboxThreadOfRunner: (runnerId: string) => Promise<string | null>;
  hasSteerShare: (threadId: string) => Promise<boolean>;
  secrets: () => Pick<ProjectSecretsService, 'list'>;
  /** Whether `userId` may delete a secret of this scope in the project. */
  mayDelete: (userId: string, projectId: string, scope: ProjectSecretScope) => Promise<boolean>;
  requests: () => Pick<SecretRequestsService, 'askDeletion'>;
}

const SCOPE_WORDS = { user: 'personal', project: 'shared' } as const;

function isScope(scope: string): scope is ProjectSecretScope {
  return scope === 'user' || scope === 'project';
}

/** The project and owner the thread's agent may ask about, or why it may not. */
async function authorize(
  deps: AgentSecretDeletionDeps,
  request: DeleteSecretRequest,
): Promise<Result<{ userId: string; projectId: string }, DeleteSecretError>> {
  const [thread, boundThread, steerShared] = await Promise.all([
    deps.loadThread(request.threadId),
    deps.sandboxThreadOfRunner(request.runnerId),
    deps.hasSteerShare(request.threadId),
  ]);
  const facts = {
    runnerOwnerId: request.runnerOwnerId,
    sandboxRunner: boundThread !== null,
    steerShared,
  };
  const refusal = ownerToolAccess(thread, true, facts, DELETE_SECRET_WORDS);
  if (refusal) return err({ kind: 'refused', message: refusal });
  if (!thread?.projectId) return err({ kind: 'not-found', message: 'Project not found.' });
  if ([thread.source, ...thread.lineage.sources].includes('automation')) {
    return err({
      kind: 'refused',
      message:
        'A thread an automation started cannot ask to delete secrets. Use the project settings.',
    });
  }
  return ok({ userId: thread.userId, projectId: thread.projectId });
}

async function askFor(
  deps: AgentSecretDeletionDeps,
  request: DeleteSecretRequest,
): Promise<Result<DeletionRequested, DeleteSecretError>> {
  const { name, scope } = request;
  if (!isScope(scope)) {
    return err({ kind: 'invalid', message: 'The scope is `user` or `project`.' });
  }
  const allowed = await authorize(deps, request);
  if (allowed.isErr()) return err(allowed.error);
  const { userId, projectId } = allowed.value;

  const listed = await deps.secrets().list(userId, projectId);
  if (listed.isErr()) return err(listed.error);
  const named = listed.value.filter((secret) => secret.name === name);
  const target = named.find((secret) => secret.scope === scope);
  const other = named.find((secret) => secret.scope !== scope);
  if (!target) {
    const hint = other
      ? ` There is a ${SCOPE_WORDS[other.scope]} one (scope "${other.scope}"): ask for that one only if it is the one the user means.`
      : '';
    return err({
      kind: 'not-found',
      message: `This project has no ${SCOPE_WORDS[scope]} secret named ${name}.${hint}`,
    });
  }
  if (!(await deps.mayDelete(userId, projectId, scope))) {
    return err({
      kind: 'forbidden',
      message: `The user may not delete a ${SCOPE_WORDS[scope]} secret of this project.`,
    });
  }
  const asked = await deps
    .requests()
    .askDeletion({ threadId: request.threadId, name, scope, reason: request.reason });
  if (asked.isErr()) return err(asked.error);
  return ok({ id: asked.value.id, name, scope, otherScopeRemains: other !== undefined });
}

export function createAgentSecretDeletion(deps: AgentSecretDeletionDeps) {
  return async function requestDeletion(
    request: DeleteSecretRequest,
  ): Promise<Result<DeletionRequested, DeleteSecretError>> {
    const failed = (cause: string) => {
      // The cause goes to the log only: a database error quotes the query.
      log.error('Could not ask to delete a project secret for an agent', {
        namespace: 'agent-secret-deletion',
        threadId: request.threadId,
        error: cause,
      });
      return err<DeletionRequested, DeleteSecretError>({
        kind: 'storage',
        message: 'The deletion could not be asked for.',
      });
    };
    try {
      const asked = await askFor(deps, request);
      if (asked.isErr() && asked.error.kind === 'storage') return failed(asked.error.message);
      return asked;
    } catch (error) {
      return failed(errorMessage(error));
    }
  };
}

/** The process's deletion requests, on the server's database. */
export const requestSecretDeletionForAgent = createAgentSecretDeletion({
  loadThread: loadThreadRow,
  sandboxThreadOfRunner,
  hasSteerShare: lineHasSteerShare,
  secrets: projectSecretsService,
  mayDelete: (userId, projectId, scope) =>
    projectAccessAllows(userId, projectId, scope === 'project' ? 'manage' : 'steer'),
  requests: secretRequests,
});

/**
 * Project secrets at agent start (openspec `project-secrets`): ask the server
 * for the secrets of the thread's project and turn them into environment
 * variables. Asked at every start and kept in memory for that run only, so a
 * changed or revoked secret applies on the next start and nothing is on disk.
 */
import type { SecretValue } from '@funny/shared/project-secrets';
import { Result, err, ok } from 'neverthrow';

import { log } from '../../lib/logger.js';
import { isObject, isString } from '../../lib/value-guards.js';

/** What the server answers to `data:get_project_secrets`. */
export interface ProjectSecretsReply {
  secrets?: SecretValue[];
  error?: string;
  message?: string;
  secretName?: string;
}

export type FetchProjectSecrets = (threadId: string) => Promise<ProjectSecretsReply | null>;

/**
 * What a server from before this change answers: its operation table has no
 * such operation. Only this refusal means "no secrets"; any other failure
 * stops the start, so an agent never runs with a secret silently missing.
 */
const OLD_SERVER_REFUSAL = 'operation is not allowed';

const defaultFetch: FetchProjectSecrets = async (threadId) => {
  const { remoteGetProjectSecrets } = await import('../remote-project-identity-client.js');
  return remoteGetProjectSecrets(threadId);
};

function isSecretValue(value: unknown): value is SecretValue {
  return (
    isObject(value) &&
    'name' in value &&
    isString(value.name) &&
    'value' in value &&
    isString(value.value)
  );
}

/** A delivered secret as the start keeps it: a description only when it is text. */
function toDeliveredSecret({ name, value, description }: SecretValue): SecretValue {
  const secret: SecretValue = { name, value };
  // Shown in the system prompt, so only a string is kept.
  if (isString(description) && description) secret.description = description;
  return secret;
}

/** The thread's project secrets, or the reason they could not be read. */
export async function loadProjectSecrets(
  threadId: string,
  fetchSecrets: FetchProjectSecrets = defaultFetch,
): Promise<Result<SecretValue[], string>> {
  let reply: ProjectSecretsReply | null;
  try {
    reply = await fetchSecrets(threadId);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === OLD_SERVER_REFUSAL) {
      log.info('Server does not serve project secrets yet; starting without them', {
        namespace: 'project-secrets',
        threadId,
      });
      return ok([]);
    }
    return err(`Could not read the project secrets: ${message}`);
  }
  if (reply?.error) {
    return err(reply.message ?? `Could not read the project secrets (${reply.error})`);
  }
  const secrets = Array.isArray(reply?.secrets)
    ? reply.secrets.filter(isSecretValue).map(toDeliveredSecret)
    : [];
  if (secrets.length > 0) {
    log.info('Project secrets loaded for agent start', {
      namespace: 'project-secrets',
      threadId,
      count: secrets.length,
    });
  }
  return ok(secrets);
}

/**
 * The agent's environment, later sources winning: project secrets, then the
 * variables funny computes (`buildAgentEnv`), then the agent execution
 * profile. A project secret overrides what the runner inherited from its shell
 * and never a variable funny set. Undefined when there is nothing to add, so
 * the orchestrator keeps the inherited environment.
 */
export function composeAgentEnv(
  secrets: readonly SecretValue[],
  baseEnv: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (secrets.length === 0) return baseEnv;
  const secretEnv = Object.fromEntries(secrets.map(({ name, value }) => [name, value]));
  return { ...secretEnv, ...baseEnv };
}

/** Applies `redact` (when there is one) to every string inside `value`, keeping its shape. */
export function redactDeep<T>(value: T, redact: ((text: string) => string) | undefined): T {
  if (!redact) return value;
  if (isString(value)) {
    // SAFETY: a string stays a string: `redact` only replaces secret values in its text.
    return redact(value) as T;
  }
  if (Array.isArray(value)) {
    // SAFETY: an array stays an array of its elements, each rebuilt with its own shape.
    return value.map((item) => redactDeep(item, redact)) as T;
  }
  if (isObject(value)) {
    const entries = Object.entries(value).map(([key, item]) => [key, redactDeep(item, redact)]);
    // SAFETY: the values redacted are agent messages and tool payloads, plain JSON objects,
    // so rebuilding one from its own enumerable entries keeps its type.
    return Object.fromEntries(entries) as T;
  }
  return value;
}

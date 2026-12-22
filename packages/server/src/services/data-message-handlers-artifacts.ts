/**
 * @domain subdomain: Artifacts
 * @domain subdomain-type: supporting
 * @domain type: handler
 * @domain layer: application
 *
 * Executors for runner → server data messages about artifacts (openspec
 * form-artifacts), part of the dispatch table in `data-message-handlers.ts`.
 * Data scope checked the runner may serve the thread's project and is not a
 * sandbox runner; `artifactAgentTools` takes the owner and the project from the
 * thread's row. A refusal is an answer the agent's command prints.
 */

import { artifactAgentTools } from './artifacts/agent.js';
import type { DataOperationHandlers } from './data-message-handler-types.js';
import { resolvePublicServerUrl } from './thread-sandboxes/public-server-url.js';

export const ARTIFACT_DATA_HANDLERS = {
  'data:create_form_artifact': async ({ ownerId, runnerId, input }) => {
    const type = 'data:create_form_artifact_response';
    const created = await artifactAgentTools.createForm(
      { threadId: input.threadId, runnerOwnerId: ownerId, runnerId },
      { markdown: input.markdown, linkLabel: input.linkLabel || undefined },
    );
    // The link's origin, when this server knows its public address.
    const origin = resolvePublicServerUrl().unwrapOr(undefined);
    return created.isOk()
      ? { type, ...created.value, ...(origin && { origin }) }
      : { type, error: created.error.kind, message: created.error.message };
  },
  'data:get_artifact_answers': async ({ ownerId, runnerId, input }) => {
    const type = 'data:get_artifact_answers_response';
    const answers = await artifactAgentTools.answers(
      { threadId: input.threadId, runnerOwnerId: ownerId, runnerId },
      input.artifactId,
    );
    return answers.isOk()
      ? { type, ...answers.value }
      : { type, error: answers.error.kind, message: answers.error.message };
  },
} satisfies Partial<DataOperationHandlers>;

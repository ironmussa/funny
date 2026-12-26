/**
 * Offers an automation made in funny as a file of its repository (openspec
 * repo-automations, D12). It goes on as it is until the pull request is merged
 * and the reading of the default branch finds its `id` (`follow.ts`).
 *
 * @domain subdomain: Automation
 * @domain type: app-service
 * @domain layer: application
 */

import { failure, type ApiFailure } from '@funny/api';
import {
  DEFAULT_AUTOMATION_PLACE,
  REPO_AUTOMATIONS_DIR,
  repoAutomationFile,
} from '@funny/shared/contracts/automations';
import { nanoid } from 'nanoid';
import { err, ok, type Result } from 'neverthrow';

import type { ServerActivities } from '../activities/server-activities.js';
import { withAttribution } from '../agent-issues/issue-text.js';
import { storedCheck } from '../automation-checks-stored.js';
import { storedIssues } from '../automation-issue-answer.js';
import { providerRefusal } from '../automation-rules.js';
import type { CodeHost, HostCallError } from '../factory/host/index.js';
import { repoFileText } from './definition.js';
import { MAX_DEFINITION_BYTES } from './read.js';
import * as store from './store.js';
import { repositoryOf } from './sync.js';

export interface SaveDeps {
  host: () => Pick<CodeHost, 'resolveRepo' | 'mayWrite' | 'proposeFile'> | null;
  activities: Pick<ServerActivities, 'recordServerActivity'>;
  nameOf: (userId: string) => Promise<string>;
}

const refusal = (status: 400 | 403 | 409 | 502, message: string) =>
  err(failure(status, message, message));

/** The file of an automation, or why it cannot be one. */
function fileOf(automation: store.AutomationRow, definitionId: string): Result<string, string> {
  const { provider, effort } = automation;
  const check = storedCheck(automation.checkConfig).unwrapOr(null);
  const issues = storedIssues(automation.issuesConfig).unwrapOr(null);
  const parsed = repoAutomationFile.safeParse({
    id: definitionId,
    name: automation.name,
    schedule: automation.schedule,
    ...(check && { check }),
    ...(issues && { issues }),
    ...(automation.runsIn !== DEFAULT_AUTOMATION_PLACE && { runs_in: automation.runsIn }),
    provider,
    model: automation.model,
    ...(effort !== null && { effort }),
    prompt: automation.prompt,
  });
  if (!parsed.success) return err(parsed.error.issues.map((issue) => issue.message).join('; '));
  const refused = providerRefusal(provider, check !== null);
  if (refused) return err(refused);
  const text = repoFileText(parsed.data);
  return Buffer.byteLength(text) > MAX_DEFINITION_BYTES
    ? err(`its file would be longer than ${MAX_DEFINITION_BYTES} bytes`)
    : ok(text);
}

async function idIsTaken(automation: store.AutomationRow, definitionId: string): Promise<boolean> {
  const [rows, following] = await Promise.all([
    store.listDefinitions(automation.projectId),
    store.followers(automation.projectId),
  ]);
  return (
    rows.some((row) => row.definitionId === definitionId && row.removedAt === null) ||
    following.some((one) => one.id !== automation.id && one.pendingDefinitionId === definitionId)
  );
}

function hostRefusal(error: HostCallError) {
  if (error.kind === 'no-access' || error.kind === 'forbidden') {
    return refusal(
      403,
      'GitHub refused it: the App or your account cannot write to the repository',
    );
  }
  return refusal(502, `The pull request could not be opened: ${error.detail ?? error.message}`);
}

/** Open the pull request; its URL. `automation` is the caller's own, in a project they steer. */
export async function proposeAutomation(
  deps: SaveDeps,
  automation: store.AutomationRow,
  definitionId: string,
): Promise<Result<string, ApiFailure>> {
  const { id: automationId, projectId, userId } = automation;
  if (automation.source === 'repo') return refusal(409, 'It is in the repository already');
  if (await idIsTaken(automation, definitionId)) {
    return refusal(409, `Another automation of the project has the id "${definitionId}"`);
  }
  const file = fileOf(automation, definitionId);
  if (file.isErr()) return refusal(400, `It cannot be saved as a file: ${file.error}`);
  const host = deps.host();
  const repo = host && (await repositoryOf(host, projectId));
  if (!host || !repo) return refusal(502, 'The project has no GitHub repository funny can reach');

  const reader = { repo, ownerId: userId, projectId };
  const writes = await host.mayWrite(reader);
  if (writes.isErr()) return hostRefusal(writes.error);
  if (!writes.value) return refusal(403, 'You cannot write to the repository');

  const path = `${REPO_AUTOMATIONS_DIR}/${definitionId}.yaml`;
  const body = `Defines the funny automation **${automation.name.replaceAll('*', '')}** in \`${path}\`.\n\nOnce it is merged, the automation that runs in funny follows this file, with its history. Close this pull request and it goes on as it is.`;
  const proposed = await host.proposeFile(reader, {
    branch: `funny/automation-${definitionId}-${nanoid(6).toLowerCase().replaceAll('_', '0')}`,
    path,
    content: file.value,
    title: `chore: save the automation "${automation.name}"`,
    body: withAttribution(body, await deps.nameOf(userId), 'Opened', 'member'),
  });
  await deps.activities.recordServerActivity(
    {
      kind: 'automation.save_to_repository',
      userId,
      projectId,
      title: `Saved the automation "${automation.name}" to the repository`,
      input: { automationId, path },
      origin: 'user',
    },
    proposed.isOk() ? { ok: true } : { ok: false, error: proposed.error.message },
  );
  if (proposed.isErr()) return hostRefusal(proposed.error);
  const { url } = proposed.value;
  await store.updateWhile(
    automationId,
    { userId },
    { pendingDefinitionId: definitionId, pendingPullRequest: url },
  );
  return ok(url);
}

/**
 * Makes the automations of a project say what their definitions say (openspec
 * repo-automations, D8 and D12). It compares what is stored, so it can run
 * after any reading, and a server that stopped halfway finishes at the next one.
 *
 * @domain subdomain: Automation
 * @domain type: app-service
 * @domain layer: application
 */

import type { ServerActivities } from '../activities/server-activities.js';
import { storedCheck } from '../automation-checks-stored.js';
import { rescheduleAutomation } from '../automation-scheduler.js';
import {
  approvalOf,
  awaitsApproval,
  changedFields,
  columnsOf,
  storedDefinition,
} from './definition.js';
import {
  type AutomationRow,
  followers,
  listDefinitions,
  type RepoAutomationRow,
  updateWhile,
} from './store.js';

export interface FollowDeps {
  activities: Pick<ServerActivities, 'recordServerActivity'>;
}

/** The columns that say which version of its definition an automation has. */
export const versionColumns = (row: RepoAutomationRow) => ({
  definitionVersion: row.definitionVersion,
  definitionCommit: row.commitSha,
});

/** Its file reached the default branch: the automation that waited becomes the one of the file. */
async function adopt(automation: AutomationRow, row: RepoAutomationRow): Promise<AutomationRow> {
  const check = storedCheck(automation.checkConfig);
  const updates = {
    source: 'repo',
    repoAutomationId: row.id,
    pendingDefinitionId: null,
    pendingPullRequest: null,
    // It ran this one until now: another in the merged file has to be approved.
    approvedCheck: check.isOk()
      ? approvalOf({ check: check.value, runsIn: automation.runsIn })
      : null,
  };
  const held = { userId: automation.userId, pendingDefinitionId: row.definitionId ?? undefined };
  const adopted = await updateWhile(automation.id, held, updates);
  return adopted ? { ...automation, ...updates } : automation;
}

async function turnOffRemoved(
  { activities }: FollowDeps,
  automation: AutomationRow,
  row: RepoAutomationRow,
): Promise<void> {
  const held = { userId: automation.userId, enabled: 1, repoAutomationId: row.id };
  if (!(await updateWhile(automation.id, held, { enabled: 0, nextRunAt: null }))) return;
  await rescheduleAutomation(automation.id);
  await activities.recordServerActivity(
    {
      kind: 'automation.unscheduled',
      userId: automation.userId,
      projectId: automation.projectId,
      title: `Automation "${automation.name}" was turned off`,
      input: { automationId: automation.id, schedule: automation.schedule.slice(0, 256) },
      origin: 'system',
    },
    { ok: false, error: `Its file ${row.path} is no longer in the repository` },
  );
}

async function takeVersion(
  { activities }: FollowDeps,
  automation: AutomationRow,
  row: RepoAutomationRow,
): Promise<void> {
  const definition = storedDefinition(row.definition);
  if (!definition) return;
  const columns = columnsOf(definition);
  const fields = changedFields(automation, columns);
  const next = { ...columns, ...versionColumns(row) };
  const held = { userId: automation.userId, repoAutomationId: row.id };
  if (!(await updateWhile(automation.id, held, next))) return;
  // Only comments or formatting: nobody needs to know.
  if (fields.length === 0) return;
  if (fields.includes('schedule')) await rescheduleAutomation(automation.id);
  const waits = automation.enabled === 1 && awaitsApproval({ ...automation, ...columns });
  await activities.recordServerActivity(
    {
      kind: 'automation.definition_changed',
      userId: automation.userId,
      projectId: automation.projectId,
      title: `Automation "${columns.name}" changed in the repository: ${fields.join(', ')}`,
      input: { automationId: automation.id, path: row.path, fields },
      origin: 'system',
    },
    waits
      ? {
          ok: false,
          error: 'What you approved changed: it does not run until you approve it again',
        }
      : { ok: true },
  );
}

/** Bring the project's automations to what is stored of its definitions. */
export async function followDefinitions(deps: FollowDeps, projectId: string): Promise<void> {
  const [rows, found] = await Promise.all([listDefinitions(projectId), followers(projectId)]);
  const byRow = new Map(rows.map((row) => [row.id, row]));
  const taken = new Set(found.map(({ repoAutomationId }) => repoAutomationId));
  for (const one of found) {
    let automation = one;
    if (automation.pendingDefinitionId !== null) {
      const merged = rows.find(
        (row) =>
          row.definitionId === automation.pendingDefinitionId &&
          row.definition !== null &&
          row.removedAt === null &&
          !taken.has(row.id),
      );
      if (!merged) continue;
      automation = await adopt(automation, merged);
    }
    const row = byRow.get(automation.repoAutomationId ?? '');
    if (!row) continue;
    if (row.removedAt !== null) await turnOffRemoved(deps, automation, row);
    else if (row.definitionVersion !== automation.definitionVersion) {
      await takeVersion(deps, automation, row);
    }
  }
}

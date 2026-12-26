/**
 * The repository's automations as a member of the project sees them (openspec
 * repo-automations, D8 and D10).
 *
 * @domain subdomain: Automation
 * @domain type: app-service
 * @domain layer: application
 */

import type { RepoAutomation, RepoAutomations } from '@funny/shared/contracts/automations';

import { githubFileUrl } from '../github-app/repo-url.js';
import {
  approvedOf,
  awaitsApproval,
  checkVersionOf,
  type RepoDefinition,
  storedDefinition,
} from './definition.js';
import * as store from './store.js';

export interface Viewer {
  userId: string;
  /** Whether they manage the project, and may turn off what others have on. */
  manages: boolean;
  nameOf: (userId: string) => Promise<string>;
}

const shown = ({ skill, ...definition }: RepoDefinition): RepoAutomation['definition'] => ({
  ...definition,
  ...(skill && { skill: skill.path }),
});

async function standing(
  automation: store.AutomationRow | undefined,
  viewer: Viewer,
): Promise<
  Pick<
    RepoAutomation,
    | 'enabled'
    | 'owner'
    | 'automationId'
    | 'awaitsApproval'
    | 'approvedCheck'
    | 'approvedPlace'
    | 'canTurnOff'
  >
> {
  if (!automation) return { enabled: false, awaitsApproval: false, canTurnOff: false };
  const enabled = automation.enabled === 1;
  const isYou = automation.userId === viewer.userId;
  const waits = enabled && awaitsApproval(automation);
  const approved = waits ? approvedOf(automation.approvedCheck) : undefined;
  return {
    enabled,
    owner: { name: await viewer.nameOf(automation.userId), isYou },
    ...(isYou && { automationId: automation.id }),
    awaitsApproval: waits,
    ...(approved && { approvedCheck: approved.check, approvedPlace: approved.place }),
    canTurnOff: enabled && (isYou || viewer.manages),
  };
}

export async function viewRepoAutomations(
  projectId: string,
  viewer: Viewer,
): Promise<RepoAutomations> {
  const [sync, rows, following] = await Promise.all([
    store.getSync(projectId),
    store.listDefinitions(projectId),
    store.followers(projectId),
  ]);
  const byRow = new Map(following.map((one) => [one.repoAutomationId, one]));
  // A removed one matters only while a member still has its history.
  const current = rows.filter((row) => row.removedAt === null || byRow.has(row.id));
  const automations = current.map(async (row): Promise<RepoAutomation> => {
    const definition = storedDefinition(row.definition);
    return {
      id: row.id,
      path: row.path,
      ...(sync?.repository &&
        sync.branch &&
        row.removedAt === null && { url: githubFileUrl(sync.repository, sync.branch, row.path) }),
      ...(row.error !== null && { error: row.error }),
      removed: row.removedAt !== null,
      ...(definition && { definition: shown(definition) }),
      checkVersion: checkVersionOf({ check: definition?.check, runsIn: definition?.runs_in }),
      ...(await standing(byRow.get(row.id), viewer)),
    };
  });
  return {
    ...(sync?.repository && { repository: sync.repository }),
    ...(sync?.checkedAt && { checkedAt: sync.checkedAt }),
    ...(sync?.error && { error: sync.error }),
    automations: await Promise.all(automations),
  };
}

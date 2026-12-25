/**
 * The automations a repository defines in `.funny/automations/` (openspec
 * repo-automations): what the ports and the server's start use of them, with
 * the live host and activities.
 *
 * @domain subdomain: Automation
 * @domain type: factory
 * @domain layer: infrastructure
 */

import { failure } from '@funny/api';
import { scheduleRepeating } from '@funny/shared/async';
import { errorMessage } from '@funny/shared/errors';

import { log } from '../../lib/logger.js';
import { projectRole } from '../../lib/server-authorizer.js';
import { decideProjectAccess } from '../../middleware/project-access.js';
import { serverActivities } from '../activities/server-activities.js';
import { ownerName } from '../agent-issues/agent-issues-live.js';
import { processFactoryEngine } from '../factory/engine/index.js';
import { projectAccessAllows } from '../project-access.js';
import { mayStartWork } from '../work-access.js';
import * as activation from './activation.js';
import * as save from './save.js';
import type { AutomationRow } from './store.js';
import { syncDueProjects, syncProject } from './sync.js';
import { viewRepoAutomations } from './view.js';

const host = () => processFactoryEngine.github();
const activities = serverActivities;
const syncDeps = { host, activities, mayWork: mayStartWork };
const activationDeps: activation.ActivationDeps = {
  activities,
  nameOf: ownerName,
  async refuse(userId, projectId, capability) {
    const refused = await decideProjectAccess(projectRole, capability, projectId, userId);
    return refused && failure(refused.status, refused.message);
  },
};

/** The project's automations as `userId`, who can see the project, sees them. */
export const repoAutomationsOf = async (userId: string, projectId: string) =>
  viewRepoAutomations(projectId, {
    userId,
    manages: await projectAccessAllows(userId, projectId, 'manage'),
    nameOf: ownerName,
  });

/** Read the repository now, for a member who asked. */
export const syncNow = (projectId: string, userId: string) =>
  syncProject(syncDeps, projectId, userId);

export const turnOnRepoAutomation = (
  userId: string,
  input: Parameters<typeof activation.turnOn>[2],
) => activation.turnOn(activationDeps, userId, input);

export const turnOffRepoAutomation = (userId: string, id: string) =>
  activation.turnOff(activationDeps, userId, id);

export const saveToRepository = (automation: AutomationRow, definitionId: string) =>
  save.proposeAutomation({ host, activities, nameOf: ownerName }, automation, definitionId);

const TICK_MS = 60_000;

/** Read the repositories whose time has come, every minute. Returns the stop. */
export function startRepoAutomationSync(): () => void {
  const stopping = new AbortController();
  const timer = scheduleRepeating(() => syncDueProjects(syncDeps, stopping.signal), TICK_MS, {
    unref: true,
    onError: (cause) =>
      log.error('Reading the repository automations failed', {
        namespace: 'automation',
        error: errorMessage(cause),
      }),
  });
  return () => {
    stopping.abort();
    timer.stop();
  };
}

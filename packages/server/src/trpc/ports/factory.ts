/**
 * The caller's own issue factory for a project (change issue-factory), for the
 * `factory` tRPC router. The procedure checked the project capability; the
 * settings service re-checks it and scopes every row to the caller. Saving
 * reschedules the server's watcher, so an enable or disable applies at once.
 */

import { type ApiFailure, type FactoryPort } from '@funny/api';
import { ResultAsync } from 'neverthrow';

import {
  processFactoryEngine,
  factoryAgentToolsWith,
  type AgentRunControl,
  createFactoryApprovalRequestsRepository,
  createFactoryQueue,
  createFactoryRunControl,
} from '../../services/factory/engine/index.js';
import { createFactoryIncidentsRepository } from '../../services/factory/roles/index.js';
import {
  createAccountPausesRepository,
  createFactoryRunsRepository,
  type FactoryRunView,
} from '../../services/factory/runs/index.js';
import { createFactorySettingsService } from '../../services/factory/settings/index.js';
import { accountLimitPortMethods } from './factory-port-account-limit.js';
import { benchmarkPortMethods } from './factory-port-benchmarks.js';
import { findingPortMethods } from './factory-port-findings.js';
import { gatePortMethods } from './factory-port-gates.js';
import { lanePortMethods } from './factory-port-lanes.js';
import { createIssueSender, queuePortMethods, type IssueSender } from './factory-port-queue.js';
import { createRunControl, runPortMethods } from './factory-port-runs.js';
import { setupPortMethods } from './factory-port-setup.js';
import { factoryScope, type FactoryPortDeps } from './factory-port-shared.js';

/**
 * Whether a base branch a member saves exists in the project's repository
 * (issue #604), read as the member; null when GitHub could not say. A server
 * with no GitHub side runs no factory, so it reads nothing and lets the save
 * through: the watcher still holds a run whose base is missing.
 */
async function baseBranchExists(
  userId: string,
  projectId: string,
  branch: string,
): Promise<boolean | null> {
  const github = processFactoryEngine.github();
  if (!github?.branchExists) return true;
  const repo = await github.resolveRepo(userId, projectId).catch(() => null);
  if (!repo) return null;
  const exists = await github.branchExists({ repo, ownerId: userId, projectId }, branch);
  return exists.isOk() ? exists.value : null;
}

/** Whether a member may write to `repo` on the host now; null when it cannot be said. */
async function mayWriteRepo(
  member: { userId: string; projectId: string },
  repo: string,
): Promise<boolean | null> {
  const host = processFactoryEngine.github();
  if (!host) return null;
  const answer = await host.mayWrite({
    repo,
    ownerId: member.userId,
    projectId: member.projectId,
  });
  return answer.unwrapOr(null);
}

/** The factory port, and the run controls and the send an agent may use. */
interface FactoryParts {
  port: FactoryPort;
  controlled: ControlRun;
  send: IssueSender;
  /** The flow a send uses when it names none: the board's default for the member. */
  defaultFlow: (userId: string, projectId: string) => ResultAsync<string | null, ApiFailure>;
}

function createFactoryParts(
  runs = createFactoryRunsRepository(),
  control = createFactoryRunControl(runs),
  queue = createFactoryQueue({ runs, control }),
  settings = createFactorySettingsService({
    validateFlow: (factoryId, projectId, flowName, options) =>
      queue.validateFlow(factoryId, projectId, flowName, options),
    branchExists: baseBranchExists,
  }),
  incidents = createFactoryIncidentsRepository(),
  requests = createFactoryApprovalRequestsRepository(),
  accountPauses = createAccountPausesRepository(),
): FactoryParts {
  const deps: FactoryPortDeps = {
    settings,
    runs,
    control,
    queue,
    incidents,
    mayWriteRepo,
    requests,
    accountPauses,
  };
  const scope = factoryScope(deps);
  const controlled = createRunControl(deps, scope);
  const send = createIssueSender(deps, scope);
  const port: FactoryPort = {
    ...runPortMethods(deps, scope, controlled),
    ...gatePortMethods(deps, scope),
    ...findingPortMethods(deps, scope),
    ...accountLimitPortMethods(deps, scope),
    ...benchmarkPortMethods(scope),
    ...queuePortMethods(deps, scope, send),
    ...lanePortMethods(deps),
    ...setupPortMethods(),
  };

  return {
    port,
    // The controls an agent has. The action type leaves `approve-merge` and `split` out.
    controlled: (action, userId, projectId, runId, askedByThread, reason) =>
      controlled(action, userId, projectId, runId, { askedByThread, reason }),
    send,
    // The settings the board shows, with the repository's definition applied.
    defaultFlow: (userId, projectId) =>
      scope.settingsWithIncident(userId, projectId).map((view) => view?.flowName ?? null),
  };
}

type ControlRun = (
  action: AgentRunControl,
  userId: string,
  projectId: string,
  runId: string,
  askedByThread: string,
  reason?: string,
) => ResultAsync<FactoryRunView, ApiFailure>;

const parts = createFactoryParts();

export const factoryPort = parts.port;

/** The factory tools of the `funny` MCP server, behind the runner's data channel. */
export const factoryAgentTools = factoryAgentToolsWith(parts.controlled, {
  send: (userId, projectId, input, askedByThread) =>
    new ResultAsync(parts.send(userId, projectId, input, askedByThread)),
  defaultFlow: parts.defaultFlow,
});

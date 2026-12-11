/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: factory
 * @domain layer: application
 *
 * The launch of a read-only role thread (openspec factory-role-runner, D7):
 * fixed by the server, whatever the flow says, as a new thread that cannot
 * write. `readOnly` is what holds it (the runner's OS sandbox); the mode and
 * the tool list are kept for a runner from before it.
 */

import { roleThreadTitle, type RoleSubject } from './role-identity.js';
import type { RoleLaunchBody, RoleThreadMode } from './role-threads.js';

/**
 * Tools a read-only role may never use: the ones that write files, and the
 * ones that would leave an unattended thread waiting for a person.
 */
export const REVIEWER_DISALLOWED_TOOLS: readonly string[] = [
  'Edit',
  'Write',
  'MultiEdit',
  'NotebookEdit',
  'ExitPlanMode',
  'AskUserQuestion',
];

/** A role's agent, every field decided. */
export interface RoleAgent {
  provider: string;
  model: string;
  /** Null: the provider's own default effort. */
  effort: string | null;
}

/** Where a role's thread runs. */
export interface RoleScope {
  projectId: string;
  mode: RoleThreadMode;
}

/** What a role asks of one thread: everything but its lifecycle. */
export interface RoleRequest {
  subject: RoleSubject;
  scope: RoleScope;
  /** Where a worktree thread starts. */
  base?: { baseBranch?: string; baseFromRemote?: boolean };
  /**
   * The agent the factory resolved for the role (openspec factory-stage-agents):
   * always explicit, so a role never runs on what the runner would pick.
   */
  agent: RoleAgent;
  prompt: string;
  /** Files the agent reads outside the checkout (the issue's text): never inlined in the prompt. */
  roleInputs?: Record<string, string>;
}

/** The launch body of `request`'s thread. */
export function roleLaunchBody(request: RoleRequest): RoleLaunchBody {
  const agent = request.agent;
  const body: RoleLaunchBody = {
    projectId: request.scope.projectId,
    title: roleThreadTitle(request.subject),
    mode: request.scope.mode,
    ...request.base,
    source: 'factory',
    readOnly: true,
    permissionMode: 'plan',
    disallowedTools: [...REVIEWER_DISALLOWED_TOOLS],
    provider: agent.provider,
    model: agent.model,
    effort: agent.effort ?? undefined,
    prompt: request.prompt,
  };
  if (request.roleInputs) body.roleInputs = request.roleInputs;
  return body;
}

/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: application
 */
/**
 * A thread's tool policy on the runner (openspec `agent-tool-policy`): the
 * copy stored when the thread is created, and the tool lists every start of
 * its agent runs with, whoever starts it. The lists a browser sends with a
 * message are not an input here.
 */

import { canEnforceNetworkPolicy, disabledProviderProblem } from '@funny/core/agents';
import type { AgentProvider, UserProfile } from '@funny/shared';
import { retiredProviderProblem } from '@funny/shared/models';
import {
  deniedToolsProviderProblem,
  ORCHESTRATOR_BUILTIN_TOOLS,
  toolListsOfPermissions,
  toolPolicyDenial,
  toolPolicyIdSchema,
  toolPolicyProviderProblem,
  type StoredToolPolicy,
  type ToolLists,
  type ToolOverride,
  type ToolPolicyId,
} from '@funny/shared/tool-policy';
import { err, ok, type Result } from 'neverthrow';

import { log } from '../lib/logger.js';
import { listPermissionRules } from './permission-rules-client.js';
import { readOnlySandboxProblem } from './sandbox-runner.js';
import { getServices } from './service-registry.js';
import { isReadOnlyThread, stageNetworkOf, toolPolicyOf } from './thread-context.js';

export type ToolPolicyError =
  | { kind: 'unknown-policy'; message: string }
  | { kind: 'profile-unreadable'; message: string };

type ProfileReader = (userId: string) => Promise<Pick<UserProfile, 'toolPermissions'> | null>;

const readStoredProfile: ProfileReader = (userId) => getServices().profile.getProfile(userId);

/**
 * The policy copy a new thread stores. `default` (or no id) copies the owner's
 * per-tool permissions as they are stored now; `orchestrator` stores the id
 * only, since funny defines it. A profile that cannot be read fails the
 * creation: a thread stored with a wrong policy would be wrong for its life.
 */
export async function resolveToolPolicy(
  userId: string,
  requestedId: string | undefined,
  readProfile: ProfileReader = readStoredProfile,
): Promise<Result<StoredToolPolicy, ToolPolicyError>> {
  const id = toolPolicyIdSchema.safeParse(requestedId ?? 'default');
  if (!id.success) {
    return err({ kind: 'unknown-policy', message: `Unknown tool policy: ${requestedId}` });
  }
  if (id.data === 'orchestrator') {
    return ok({ id: 'orchestrator', allowedTools: [], disallowedTools: [] });
  }
  try {
    const profile = await readProfile(userId);
    return ok({ id: 'default', ...toolListsOfPermissions(profile?.toolPermissions) });
  } catch (error) {
    return err({
      kind: 'profile-unreadable',
      message: `Could not read the owner's tool permissions: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
}

export interface StartToolsInput {
  thread: { userId?: string | null; toolPolicy?: string | null } | undefined;
  /** The checkout the saved "always allow" rules belong to; none for a scratch thread. */
  projectPath: string | undefined;
  override?: ToolOverride;
}

export interface StartTools extends ToolLists {
  policy: ToolPolicyId;
}

/**
 * The lists of the thread's policy: the stored copy, or for a thread from
 * before the change its owner's permissions as they are now. When those cannot
 * be read the agent starts with nothing allowed, so every tool asks.
 */
async function policyLists(
  thread: StartToolsInput['thread'],
  readProfile: ProfileReader,
): Promise<StartTools> {
  const stored = toolPolicyOf(thread ?? undefined);
  if (stored?.id === 'orchestrator') {
    // Allowed without asking: what it may call at all is `toolPolicyDenial`'s decision.
    return {
      policy: 'orchestrator',
      allowedTools: [...ORCHESTRATOR_BUILTIN_TOOLS],
      disallowedTools: [],
    };
  }
  if (stored) {
    return {
      policy: stored.id,
      allowedTools: [...stored.allowedTools],
      disallowedTools: [...stored.disallowedTools],
    };
  }
  if (!thread?.userId) return { policy: 'default', ...toolListsOfPermissions(null) };
  try {
    const profile = await readProfile(thread.userId);
    return { policy: 'default', ...toolListsOfPermissions(profile?.toolPermissions) };
  } catch (error) {
    log.warn('Could not read the tool permissions of a thread without a stored policy', {
      namespace: 'tool-policy',
      userId: thread.userId,
      error: error instanceof Error ? error.message : String(error),
    });
    return { policy: 'default', allowedTools: [], disallowedTools: [] };
  }
}

/**
 * The tools the owner's saved "always allow" rules allow whatever their input,
 * for this checkout. A rule with a pattern allows some calls only: the pre-tool
 * hook looks it up per call.
 */
async function savedAllowRules(userId: string, projectPath: string): Promise<string[]> {
  try {
    const rules = await listPermissionRules({ userId, projectPath });
    return rules
      .filter((rule) => rule.decision === 'allow' && !rule.pattern)
      .map((rule) => rule.toolName);
  } catch (error) {
    log.warn('Could not read the saved permission rules', {
      namespace: 'tool-policy',
      userId,
      projectPath,
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

/**
 * The allowed and denied tools one start of the thread's agent runs with:
 * its policy, then a trusted creator's lists for this start (its allowed list
 * replaces the policy's, its denied list adds to it), then the saved "always
 * allow" rules without a pattern. Nothing here
 * removes a tool the policy denies, and an orchestrator's calls are decided by
 * `toolPolicyDenial` whatever these lists hold.
 */
export async function effectiveToolLists(
  input: StartToolsInput,
  sources: { readProfile?: ProfileReader; savedAllowRules?: typeof savedAllowRules } = {},
): Promise<StartTools> {
  const base = await policyLists(input.thread, sources.readProfile ?? readStoredProfile);
  const allowed = new Set(input.override?.allowedTools ?? base.allowedTools);
  const disallowed = new Set([...base.disallowedTools, ...(input.override?.disallowedTools ?? [])]);
  const userId = input.thread?.userId;
  if (userId && input.projectPath) {
    const rules = await (sources.savedAllowRules ?? savedAllowRules)(userId, input.projectPath);
    for (const tool of rules) allowed.add(tool);
  }
  return {
    policy: base.policy,
    // The policy is a ceiling: nothing above puts a tool it refuses on the list.
    allowedTools: [...allowed].filter(
      (tool) => !disallowed.has(tool) && toolPolicyDenial(base.policy, tool) === null,
    ),
    disallowedTools: [...disallowed],
  };
}

export type { ToolOverride };

/**
 * Why a start cannot run on its provider, or null. A provider funny no longer
 * has or the user turned off, the thread's policy, and the thread's and its creator's denied tools: a provider
 * that ignores one of them would run what the user refused.
 */
export function unenforceableLimits(
  { provider }: { provider: AgentProvider },
  tools: StartTools,
  thread:
    | (Parameters<typeof isReadOnlyThread>[0] & Parameters<typeof stageNetworkOf>[0])
    | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const readOnly = thread ? isReadOnlyThread(thread) : false;
  const sandboxProblem = readOnly ? readOnlySandboxProblem(env) : null;
  if (sandboxProblem) return sandboxProblem;
  const network = stageNetworkOf(thread);
  const support = network ? canEnforceNetworkPolicy(provider, network) : null;
  if (support && !support.ok) return `${support.reason}.`;
  return (
    retiredProviderProblem(provider) ??
    disabledProviderProblem(provider) ??
    toolPolicyProviderProblem(tools.policy, provider) ??
    deniedToolsProviderProblem(provider, tools.disallowedTools, readOnly)
  );
}

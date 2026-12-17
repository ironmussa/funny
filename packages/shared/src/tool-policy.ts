/**
 * The tool policy of a thread (openspec `agent-tool-policy`): what its agent is
 * offered and may call. A copy is stored on the thread when it is created
 * (`threads.tool_policy`) and the runner applies it at every start of the
 * agent, whoever starts it.
 *
 * This is about an AGENT's tools. The access of people (admin, member, view,
 * steer) is another thing, with its own vocabulary.
 *
 * Browser-safe: no node or DB import.
 */

import { z } from 'zod';

import type { AgentProvider } from './primitives.js';

/** `default`: the owner's per-tool permissions. `orchestrator`: starts and follows threads, executes nothing. */
export const TOOL_POLICY_IDS = ['default', 'orchestrator'] as const;
export type ToolPolicyId = (typeof TOOL_POLICY_IDS)[number];

export const toolPolicyIdSchema = z.enum(TOOL_POLICY_IDS);

/**
 * The copy stored on a thread. For `default` the lists are the owner's
 * per-tool permissions at creation (a tool set to "ask" is in neither). For
 * `orchestrator` they are empty: the id selects funny's own definition below,
 * so a fix to it reaches existing threads.
 */
export const storedToolPolicySchema = z.object({
  id: toolPolicyIdSchema,
  allowedTools: z.array(z.string()),
  disallowedTools: z.array(z.string()),
});
export type StoredToolPolicy = z.infer<typeof storedToolPolicySchema>;

/** The stored column's value, or null when it is absent or unreadable. */
export function parseStoredToolPolicy(raw: string | null | undefined): StoredToolPolicy | null {
  if (!raw) return null;
  try {
    const parsed = storedToolPolicySchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The policy id of a stored column; `default` for a thread from before the change. */
export function storedToolPolicyId(raw: string | null | undefined): ToolPolicyId {
  return parseStoredToolPolicy(raw)?.id ?? 'default';
}

/**
 * The providers on which funny can refuse a call before it runs (the Claude
 * SDK's pre-tool hook). A policy that refuses tools starts nowhere else.
 */
export const TOOL_POLICY_PROVIDERS: readonly AgentProvider[] = ['claude'];

/** True when `policy` refuses tools, so it needs a provider of `TOOL_POLICY_PROVIDERS`. */
export function isRestrictingToolPolicy(policy: ToolPolicyId): boolean {
  return policy !== 'default';
}

/** Why `policy` cannot start on `provider`, or null when it can. */
export function toolPolicyProviderProblem(
  policy: ToolPolicyId,
  provider: string | null | undefined,
): string | null {
  if (!isRestrictingToolPolicy(policy)) return null;
  if (TOOL_POLICY_PROVIDERS.some((allowed) => allowed === provider)) return null;
  return `The Orchestrator policy needs Claude: funny cannot hold ${provider || 'this provider'} to it.`;
}

/** The tools every user sets a permission for in Preferences. */
export const STANDARD_TOOLS = [
  'Read',
  'Edit',
  'Write',
  'Bash',
  'Glob',
  'Grep',
  'WebSearch',
  'WebFetch',
  'Task',
  'TodoWrite',
  'NotebookEdit',
] as const;

export interface ToolLists {
  allowedTools: string[];
  disallowedTools: string[];
}

/**
 * The allowed and denied lists of a user's per-tool permissions. A tool set to
 * "ask" is in neither list. A user who never saved permissions allows every
 * standard tool.
 */
export function toolListsOfPermissions(
  permissions: Record<string, string> | null | undefined,
): ToolLists {
  if (!permissions) return { allowedTools: [...STANDARD_TOOLS], disallowedTools: [] };
  const allowedTools: string[] = [];
  const disallowedTools: string[] = [];
  for (const [tool, permission] of Object.entries(permissions)) {
    if (permission === 'allow') allowedTools.push(tool);
    else if (permission === 'deny') disallowedTools.push(tool);
  }
  return { allowedTools, disallowedTools };
}

/** The name the agent sees for a tool of funny's own MCP server. */
const FUNNY_MCP_PREFIX = 'mcp__funny__';

/**
 * What an orchestrator's agent may call. An allowlist: a tool the SDK or a
 * server adds tomorrow is refused until it is listed here.
 */
const ORCHESTRATOR_BUILTIN_TOOLS: readonly string[] = [
  'Read',
  'Glob',
  'Grep',
  'WebSearch',
  'WebFetch',
  'AskUserQuestion',
  'TodoWrite',
  'TaskCreate',
  'TaskGet',
  'TaskList',
  'TaskUpdate',
  'ToolSearch',
  'Skill',
  'Agent',
  'Task',
  'EnterPlanMode',
  'ExitPlanMode',
];

/** funny's own tools an orchestrator is offered: threads, watchers and the factory. */
const ORCHESTRATOR_FUNNY_TOOLS: readonly string[] = [
  'funny_spawn_thread',
  'funny_read_thread',
  'funny_thread_changes',
  'funny_search_threads',
  'funny_send_to_thread',
  'funny_thread_set_stage',
  'funny_watch',
];
const ORCHESTRATOR_FUNNY_PREFIXES: readonly string[] = ['funny_factory_'];

/** True for a tool of funny's MCP server (by its bare name) an orchestrator is offered. */
export function orchestratorOffersFunnyTool(name: string): boolean {
  return (
    ORCHESTRATOR_FUNNY_TOOLS.includes(name) ||
    ORCHESTRATOR_FUNNY_PREFIXES.some((prefix) => name.startsWith(prefix))
  );
}

export const ORCHESTRATOR_REFUSAL =
  'This thread only orchestrates: it starts threads and follows them. Start a thread for this work with funny_spawn_thread.';

/**
 * Why `toolName` is refused under `policy`, or null when the policy lets the
 * call go on to the saved rules and the permission mode. Pure: the runner's
 * pre-tool hook calls it for the agent and for its sub-agents alike.
 */
export function toolPolicyDenial(
  policy: ToolPolicyId | null | undefined,
  toolName: string,
): string | null {
  if (policy !== 'orchestrator') return null;
  if (ORCHESTRATOR_BUILTIN_TOOLS.includes(toolName)) return null;
  if (
    toolName.startsWith(FUNNY_MCP_PREFIX) &&
    orchestratorOffersFunnyTool(toolName.slice(FUNNY_MCP_PREFIX.length))
  ) {
    return null;
  }
  return ORCHESTRATOR_REFUSAL;
}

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

import { parseStoredJson } from './json-validation.js';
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
  /**
   * Set when an automation or a workflow step created the thread with limits of
   * its own: they are in the lists above, so every start holds them, and the
   * thread stays below its owner's Default policy.
   */
  limitedBy: z.literal('automation').optional(),
});
export type StoredToolPolicy = z.infer<typeof storedToolPolicySchema>;

/**
 * The policy a thread stores when its creator limits it for good (an
 * automation, a workflow step): its allowed list replaces the policy's and its
 * denied list adds to it, as they do for one start (`ToolOverride`).
 */
export function limitedToolPolicy(base: StoredToolPolicy, limits: ToolOverride): StoredToolPolicy {
  const disallowedTools = [
    ...new Set([...base.disallowedTools, ...(limits.disallowedTools ?? [])]),
  ];
  return {
    id: base.id,
    allowedTools: (limits.allowedTools ?? base.allowedTools).filter(
      (tool) => !disallowedTools.includes(tool),
    ),
    disallowedTools,
    limitedBy: 'automation',
  };
}

/** The stored column's value, or null when it is absent or unreadable. */
export function parseStoredToolPolicy(raw: string | null | undefined): StoredToolPolicy | null {
  if (!raw) return null;
  const parsed = parseStoredJson(storedToolPolicySchema, raw, 'tool policy');
  return parsed.ok ? parsed.value : null;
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

/**
 * Where a thread started with `funny_spawn_thread` works when the call names no
 * mode: an orchestrator starts several at once, so each gets its own branch and
 * folder (openspec orchestrator-crew-wake, D2).
 */
export function defaultSpawnMode(parentPolicy: ToolPolicyId): 'local' | 'worktree' {
  return parentPolicy === 'orchestrator' ? 'worktree' : 'local';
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

/**
 * Providers whose agent process applies a list of denied tools
 * (`core/agents/sdk-claude.ts`, `core/agents/pi-sdk.ts`). Another provider runs
 * with its whole tool surface whatever the list says.
 */
export const TOOL_LIST_PROVIDERS: readonly AgentProvider[] = ['claude', 'pi'];

/**
 * The denied tools that Codex holds anyway. Its question tool is left out of
 * every start that denies it (`codexConfigOverrides`). A read-only thread runs
 * in Codex's read-only permission profile: nothing is written, there is no
 * network, and nobody is asked. A shell command still runs there, confined.
 */
const CODEX_HELD_TOOLS: readonly string[] = ['AskUserQuestion'];
const CODEX_READ_ONLY_HELD_TOOLS: readonly string[] = [
  ...CODEX_HELD_TOOLS,
  'Edit',
  'Write',
  'MultiEdit',
  'NotebookEdit',
  'Bash',
  'WebFetch',
  'ExitPlanMode',
];

/**
 * Why a start that denies `deniedTools` cannot run on `provider`, or null when
 * each of them is held there. A denied tool is unavailable or the agent does
 * not start: it never runs with a denial nobody applies.
 */
export function deniedToolsProviderProblem(
  provider: string | null | undefined,
  deniedTools: readonly string[],
  readOnly: boolean,
): string | null {
  if (TOOL_LIST_PROVIDERS.some((applies) => applies === provider)) return null;
  const codexHeld = readOnly ? CODEX_READ_ONLY_HELD_TOOLS : CODEX_HELD_TOOLS;
  const held = provider === 'codex' ? codexHeld : [];
  const unheld = deniedTools.filter((tool) => !held.includes(tool));
  if (unheld.length === 0) return null;
  return (
    `This thread denies ${unheld.join(', ')}, and funny cannot hold ${provider || 'this provider'} to that. ` +
    `Use ${TOOL_LIST_PROVIDERS.join(' or ')}, or allow the tool in Preferences and start a new thread.`
  );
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
export const ORCHESTRATOR_BUILTIN_TOOLS: readonly string[] = [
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

/** funny's own tools an orchestrator is offered: threads, watchers, issues and the factory. */
const ORCHESTRATOR_FUNNY_TOOLS: readonly string[] = [
  'funny_spawn_thread',
  'funny_read_thread',
  'funny_thread_changes',
  'funny_search_threads',
  'funny_send_to_thread',
  'funny_thread_set_stage',
  'funny_remove_queued_message',
  'funny_watch',
  // Names only, never a value: which credentials exist, to name them in a brief.
  'funny_list_secrets',
  // The owner's settings, credentials only as configured or not.
  'funny_settings_get',
];
// The issue tools (openspec project-orchestrator-tools): an orchestrator runs
// no command, so this is how it opens and keeps the project's issues.
const ORCHESTRATOR_FUNNY_PREFIXES: readonly string[] = ['funny_factory_', 'funny_issue_'];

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

/**
 * The tools of funny's MCP server that run something on the thread's checkout,
 * by bare name. They follow the thread's decision about Bash: with Bash denied
 * they are neither listed nor callable.
 */
export const FUNNY_COMMAND_TOOLS: readonly string[] = [
  'funny_run_command',
  'funny_stop_command',
  'funny_run_checks',
  'funny_move_to_worktree',
];

/** True when a start has no shell: Bash is denied, or the mode is `ask`, which removes it. */
export function deniesShell(
  disallowedTools: readonly string[] | undefined,
  permissionMode?: string,
): boolean {
  return permissionMode === 'ask' || (disallowedTools ?? []).includes('Bash');
}

/** Why a funny command tool is refused with `disallowedTools`, or null. */
export function commandToolDenial(
  toolName: string,
  disallowedTools: readonly string[] | undefined,
): string | null {
  if (!deniesShell(disallowedTools) || !toolName.startsWith(FUNNY_MCP_PREFIX)) return null;
  if (!FUNNY_COMMAND_TOOLS.includes(toolName.slice(FUNNY_MCP_PREFIX.length))) return null;
  return 'This thread may not run commands: Bash is denied, and so are the tools that run one.';
}

/** A funny tool that runs a command, approved as the Bash call it stands for. */
export function isShellTool(toolName: string): boolean {
  return (
    toolName === `${FUNNY_MCP_PREFIX}funny_run_command` ||
    toolName === `${FUNNY_MCP_PREFIX}funny_run_checks`
  );
}

/** The fields of a tool call's input that `shellCommandOfTool` reads, not yet checked. */
export interface ShellToolInput {
  command?: unknown;
  kind?: unknown;
  scope?: unknown;
  filter?: unknown;
}

const shellToolInput = z.looseObject({
  command: z.string().optional(),
  kind: z.string().optional(),
  scope: z.array(z.string()).optional(),
  filter: z.string().optional(),
});

/**
 * The command a call to `funny_run_command` or `funny_run_checks` would run, or
 * null for any other tool. Such a call is asked about, allowed and matched
 * against saved rules as a Bash call with this command. A check without its own
 * command reads as `funny_run_checks <kind> …`, so its saved rule covers checks only.
 */
export function shellCommandOfTool(
  toolName: string,
  input: ShellToolInput | null | undefined,
): string | null {
  if (!isShellTool(toolName)) return null;
  const parsed = shellToolInput.safeParse(input);
  const fields = parsed.success ? parsed.data : {};
  if (fields.command) return fields.command;
  if (toolName.endsWith('funny_run_command')) return '';
  return ['funny_run_checks', fields.kind, ...(fields.scope ?? []), fields.filter]
    .filter(Boolean)
    .join(' ');
}

const bodyToolLists = z.looseObject({
  allowedTools: z.array(z.string()).optional(),
  disallowedTools: z.array(z.string()).optional(),
});

/** The lists a trusted creator on the server sets for one start of a thread's agent. */
export interface ToolOverride {
  allowedTools?: string[];
  disallowedTools?: string[];
}

/**
 * A creation or follow-up body as a trusted creator on the server sends it to
 * the runner (an automation, a factory step, a role): its `allowedTools` /
 * `disallowedTools` become `toolOverride`, the only lists the runner applies
 * on top of the thread's policy. A browser's body never goes through here: the
 * server refuses `toolOverride` on its requests.
 */
export function withToolOverride<T extends object>(body: T) {
  const lists = bodyToolLists.safeParse(body);
  if (!lists.success) return body;
  const { allowedTools, disallowedTools } = lists.data;
  if (allowedTools === undefined && disallowedTools === undefined) return body;
  return {
    ...body,
    // Left out of the JSON: the runner reads `toolOverride` only.
    allowedTools: undefined,
    disallowedTools: undefined,
    toolOverride: { allowedTools, disallowedTools },
  };
}

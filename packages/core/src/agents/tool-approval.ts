/**
 * Whether a tool call needs the user's approval, and the wait for it: one rule
 * for every provider whose loop funny can hold before a call runs (Claude's
 * pre-tool hook, pi's `tool_call` event, the LLM API loop).
 */
import { shellCommandOfTool, STANDARD_TOOLS } from '@funny/shared/tool-policy';

import { PermissionQueue, type AskedCall } from './permission-queue.js';
import { ruleInputOf } from './sdk-claude-helpers.js';
import type {
  CLIPermissionRequestMessage,
  ClaudeProcessOptions,
  PermissionDecision,
} from './types.js';

/**
 * MCP servers whose tools must go through the thread's permission mode instead
 * of being auto-allowed. `funny_browser` acts on real (often logged-in) web
 * pages and `funny_desktop` on the user's own desktop apps, so in an
 * ask-before-acting mode each action is approved by the user.
 */
const PERMISSION_GATED_MCP_SERVERS: ReadonlySet<string> = new Set([
  'funny_browser',
  'funny_desktop',
  'funny_device',
]);

/** `mcp__<server>__*` allow-list entries for every server that is not permission-gated. */
export function mcpAutoAllowWildcards(serverNames: string[]): string[] {
  return serverNames.flatMap((name) =>
    PERMISSION_GATED_MCP_SERVERS.has(name) ? [] : [`mcp__${name}__*`],
  );
}

/** What confirmEdit asks about whatever the lists say: an Allow in Preferences is not an answer. */
const CONFIRM_EDIT_TOOLS: ReadonlySet<string> = new Set([
  'Edit',
  'MultiEdit',
  'Write',
  'Bash',
  'NotebookEdit',
]);

/**
 * Tools that only organize the agent's own work: they touch no file, page or
 * network, so they need no approval unless the owner set them to Ask.
 */
const ORGANIZING_TOOLS: ReadonlySet<string> = new Set([
  'TodoWrite',
  'TaskCreate',
  'TaskGet',
  'TaskList',
  'TaskUpdate',
  'TaskOutput',
  'TaskStop',
  'BashOutput',
  'KillShell',
  'ToolSearch',
  'Skill',
  'EnterPlanMode',
  'ExitPlanMode',
  'AskUserQuestion',
  'Think',
]);

/** Newer names of a tool the owner sets a permission for under its old name. */
const TOOL_ALIASES = new Map([['Agent', 'Task']]);

export interface ApprovalRules {
  /** funny's permission mode, before any provider mapping. */
  mode: string | undefined;
  /** Tools allowed without asking, with `mcp__<server>__*` wildcards. */
  allowedTools: readonly string[] | undefined;
  /** Standard tools the owner set to Ask. */
  askTools?: readonly string[];
}

/** The MCP server of a tool named `mcp__<server>__<tool>`, or null for any other tool. */
function serverOfTool(toolName: string): string | null {
  return /^mcp__(.+?)__./.exec(toolName)?.[1] ?? null;
}

function onAllowList(allowed: readonly string[], toolName: string): boolean {
  const server = serverOfTool(toolName);
  return allowed.includes(toolName) || (server !== null && allowed.includes(`mcp__${server}__*`));
}

/**
 * True when the thread's mode asks the user before `toolName` runs. Only
 * `confirmEdit` and `ask` do. A tool is asked about when confirmEdit names it,
 * when the owner set it to Ask, when its server is permission-gated, or when it
 * is on no allow-list at all: a tool a provider adds tomorrow is asked about
 * until someone allows it.
 */
export function needsApproval(toolName: string, rules: ApprovalRules): boolean {
  if (rules.mode !== 'confirmEdit' && rules.mode !== 'ask') return false;
  const name = TOOL_ALIASES.get(toolName) ?? toolName;
  if (rules.mode === 'confirmEdit' && CONFIRM_EDIT_TOOLS.has(name)) return true;
  if (rules.askTools?.includes(name)) return true;
  if (PERMISSION_GATED_MCP_SERVERS.has(serverOfTool(toolName) ?? '')) return true;
  if (ORGANIZING_TOOLS.has(name)) return false;
  return rules.allowedTools !== undefined && !onAllowList(rules.allowedTools, name);
}

/** The standard tools in neither list: those the owner set to Ask in Preferences. */
export function toolsSetToAsk(
  allowedTools: readonly string[] | undefined,
  disallowedTools: readonly string[] | undefined,
): string[] {
  if (!allowedTools) return [];
  return STANDARD_TOOLS.filter(
    (tool) => !allowedTools.includes(tool) && !(disallowedTools ?? []).includes(tool),
  );
}

/** The reason an agent reads when the user says no. */
function deniedByUser(toolName: string): string {
  // Not worded as a permission denial: the runtime reads those as a new request.
  return `The user said no to this ${toolName} call. Continue without it.`;
}

export const DENIED_BY_RULE = 'Denied by saved permission rule';

const GIVEN_UP = 'Not run: the user did not answer, and the session goes on with new input.';

export type ApprovalAnswer = { allowed: true } | { allowed: false; reason: string };

/** The approvals one live process waits on: each is a card bound to one call. */
export class ToolApprovals {
  private readonly queue = new PermissionQueue();

  constructor(private readonly showCard: (card: CLIPermissionRequestMessage) => void) {}

  /** Show the card of `call` and wait for the user's answer. */
  async ask(
    call: AskedCall & { toolCallId: string },
    signal?: AbortSignal,
  ): Promise<ApprovalAnswer> {
    const { toolCallId, toolName, toolInput } = call;
    const showCard = (requestId: string) =>
      this.showCard({
        type: 'permission_request',
        requestId,
        toolCallId,
        toolName,
        toolInput,
        canAlwaysAllow: true,
        canDeny: true,
        transport: 'codex-acp',
      });
    const decision = await this.queue.ask({ toolName, toolInput, showCard }, signal);
    if (decision === null) return { allowed: false, reason: GIVEN_UP };
    if (decision === 'deny') return { allowed: false, reason: deniedByUser(toolName) };
    return { allowed: true };
  }

  respond(requestId: string, decision: PermissionDecision): boolean {
    return this.queue.respond(requestId, decision);
  }

  get(requestId: string): AskedCall | undefined {
    return this.queue.get(requestId);
  }

  /** Give up every waiting call: the user stopped the turn or sent something else. */
  cancelAll(): void {
    this.queue.cancelAll();
  }
}

/** Rule answers of a saved decision, or null; a lookup that fails asks the user. */
async function savedDecision(
  lookup: ClaudeProcessOptions['permissionRuleLookup'],
  call: AskedCall,
): Promise<'allow' | 'deny' | null> {
  if (!lookup) return null;
  try {
    return (await lookup(call))?.decision ?? null;
  } catch {
    return null;
  }
}

/**
 * A tool call as saved rules, cards and the mode read it: a funny tool that
 * runs a command is the Bash call it stands for.
 */
export function askedCallOf(toolName: string, input: Parameters<typeof ruleInputOf>[1]): AskedCall {
  const command = shellCommandOfTool(toolName, input);
  if (command !== null) return { toolName: 'Bash', toolInput: command };
  return { toolName, toolInput: ruleInputOf(toolName, input) };
}

/**
 * Hold one call of a provider loop that has no permission channel of its own
 * (pi, the LLM API) to the thread's mode. `autoEdit` runs everything, as on
 * every provider; a mode the loop does not know asks.
 */
export async function holdToMode(
  options: ClaudeProcessOptions,
  approvals: ToolApprovals,
  request: AskedCall & { toolCallId: string },
  signal?: AbortSignal,
): Promise<ApprovalAnswer> {
  const mode = options.originalPermissionMode;
  if (mode === undefined || mode === 'autoEdit' || mode === 'bypassPermissions') {
    return { allowed: true };
  }
  const { toolName, toolInput } = request;
  if (CONFIRM_EDIT_TOOLS.has(toolName) && (mode === 'plan' || mode === 'ask')) {
    return {
      allowed: false,
      reason: `${toolName} is not available in ${mode} mode: read, and answer in text.`,
    };
  }
  const saved = await savedDecision(options.permissionRuleLookup, { toolName, toolInput });
  if (saved === 'deny') return { allowed: false, reason: DENIED_BY_RULE };
  const rules: ApprovalRules = {
    mode: mode === 'ask' ? 'ask' : 'confirmEdit',
    allowedTools: [
      ...(options.allowedTools ?? STANDARD_TOOLS),
      ...mcpAutoAllowWildcards(Object.keys(options.mcpServers ?? {})),
    ],
    askTools: options.askTools,
  };
  if (saved === 'allow' || !needsApproval(toolName, rules)) return { allowed: true };
  return approvals.ask(request, signal);
}

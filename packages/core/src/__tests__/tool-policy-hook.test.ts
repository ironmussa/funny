/**
 * The pre-tool hook of a Claude agent under a tool policy (openspec
 * agent-tool-policy): what the Orchestrator policy refuses is refused before
 * any saved rule, permission mode or host executor, for the agent and for its
 * sub-agents; the Default policy leaves the hook as it was.
 */
import { describe, expect, test } from 'bun:test';

import { ORCHESTRATOR_REFUSAL } from '@funny/shared/tool-policy';

import { SDKClaudeProcess } from '../agents/sdk-claude.js';

const hook = (proc: SDKClaudeProcess, input: Record<string, unknown>) =>
  // SAFETY: the hook is private; the SDK calls it with this shape.
  (proc as any).preToolUseHook(input, undefined, { signal: new AbortController().signal });

function orchestrator() {
  const calls = { lookups: 0, bypasses: 0 };
  const proc = new SDKClaudeProcess({
    prompt: 'orchestrate',
    cwd: '/work/tree',
    toolPolicy: 'orchestrator',
    // The owner approved edits for the whole thread...
    permissionMode: 'acceptEdits',
    originalPermissionMode: 'autoEdit',
    // ...and Bash is allowed without asking by the lists and by a saved rule.
    allowedTools: ['Read', 'Bash', 'Edit'],
    permissionRuleLookup: async () => {
      calls.lookups += 1;
      return { decision: 'allow' };
    },
    bypassExecutor: async () => {
      calls.bypasses += 1;
      return { output: 'ran on the host' };
    },
  });
  return { proc, calls };
}

describe('the pre-tool hook of an orchestrator', () => {
  test('Bash is denied with the redirection, whatever the saved rule and the mode say', async () => {
    const { proc, calls } = orchestrator();
    const decision = await hook(proc, { tool_name: 'Bash', tool_input: { command: 'bun test' } });
    expect(decision.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(decision.hookSpecificOutput.permissionDecisionReason).toBe(ORCHESTRATOR_REFUSAL);
    // Decided before the saved rules and the host executor: neither ran.
    expect(calls).toEqual({ lookups: 0, bypasses: 0 });
  });

  test.each([
    'Edit',
    'Write',
    'NotebookEdit',
    'mcp__chrome-devtools__click',
    'mcp__funny__funny_run_command',
  ])('%s is denied', async (tool) => {
    const { proc } = orchestrator();
    const decision = await hook(proc, {
      tool_name: tool,
      tool_input: { file_path: '/work/tree/a.ts' },
    });
    expect(decision.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(decision.hookSpecificOutput.permissionDecisionReason).toContain('funny_spawn_thread');
  });

  // The SDK sends a sub-agent's tool calls through the same hook, marked with its agent_id.
  test("a sub-agent's Edit is denied like the thread's own", async () => {
    const { proc, calls } = orchestrator();
    const decision = await hook(proc, {
      tool_name: 'Edit',
      tool_input: { file_path: '/work/tree/a.ts' },
      agent_id: 'sub-1',
    });
    expect(decision.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(decision.hookSpecificOutput.permissionDecisionReason).toBe(ORCHESTRATOR_REFUSAL);
    expect(calls.lookups).toBe(0);
  });

  test.each(['Read', 'Grep', 'mcp__funny__funny_spawn_thread', 'mcp__funny__funny_read_thread'])(
    '%s is not denied by the policy',
    async (tool) => {
      const { proc } = orchestrator();
      const decision = await hook(proc, {
        tool_name: tool,
        tool_input: { file_path: '/work/tree/a.ts' },
      });
      expect(decision?.hookSpecificOutput?.permissionDecision).not.toBe('deny');
    },
  );
});

describe('the pre-tool hook of a Default thread', () => {
  test('the policy refuses nothing: Bash goes on to the saved rules as before', async () => {
    let lookups = 0;
    const proc = new SDKClaudeProcess({
      prompt: 'work',
      cwd: '/work/tree',
      toolPolicy: 'default',
      permissionRuleLookup: async () => {
        lookups += 1;
        return { decision: 'allow' };
      },
    });
    const decision = await hook(proc, { tool_name: 'Bash', tool_input: { command: 'ls' } });
    expect(decision?.hookSpecificOutput?.permissionDecision).not.toBe('deny');
    expect(lookups).toBe(1);
  });
});

/** funny's tools that run a command follow the thread's decision about Bash. */
describe("the pre-tool hook on funny's command tools", () => {
  const RUN = 'mcp__funny__funny_run_command';
  const CHECKS = 'mcp__funny__funny_run_checks';
  type CallInput = Record<string, string | string[]>;
  type ProcOptions = ConstructorParameters<typeof SDKClaudeProcess>[0];
  const thread = (options: Partial<ProcOptions>) =>
    new SDKClaudeProcess({
      prompt: 'work',
      cwd: '/work/tree',
      toolPolicy: 'default',
      originalPermissionMode: 'autoEdit',
      ...options,
    });
  const decide = async (proc: SDKClaudeProcess, tool_name: string, tool_input: CallInput) =>
    (await hook(proc, { tool_name, tool_input })).hookSpecificOutput.permissionDecision;
  /** `paused` when the hook holds the call until the process is replaced. */
  const decideOrPause = (proc: SDKClaudeProcess, tool: string, input: CallInput) =>
    Promise.race([decide(proc, tool, input), Bun.sleep(20).then(() => 'paused')]);

  test.each([RUN, CHECKS, 'mcp__funny__funny_stop_command', 'mcp__funny__funny_move_to_worktree'])(
    '%s is denied with Bash, saved rule or not',
    async (tool) => {
      const proc = thread({
        disallowedTools: ['Bash'],
        permissionRuleLookup: async () => ({ decision: 'allow' }),
      });
      expect(await decide(proc, tool, { command: 'id' })).toBe('deny');
      expect(await decide(proc, 'mcp__funny__funny_read_thread', {})).toBe('allow');
    },
  );

  test('they run where Bash is not denied', async () => {
    const proc = thread({ disallowedTools: ['WebFetch'] });
    expect(await decideOrPause(proc, RUN, { command: 'id' })).toBe('allow');
  });

  test('confirmEdit pauses them like Bash, and allows them once Bash is', async () => {
    const asks = { originalPermissionMode: 'confirmEdit' } as const;
    for (const tool of ['Bash', RUN, CHECKS]) {
      expect(await decideOrPause(thread(asks), tool, { command: 'id' })).toBe('paused');
      const approved = thread({ ...asks, allowedTools: ['Bash'] });
      expect(await decideOrPause(approved, tool, { command: 'id' })).toBe('allow');
    }
  });

  test('a saved Bash rule is matched against the command they would run', async () => {
    const asked: { toolName: string; toolInput?: string }[] = [];
    const proc = thread({
      originalPermissionMode: 'confirmEdit',
      permissionRuleLookup: async (query) => {
        asked.push(query);
        return query.toolInput?.startsWith('git') ? { decision: 'allow' } : null;
      },
    });
    expect(await decideOrPause(proc, RUN, { command: 'git status' })).toBe('allow');
    expect(await decideOrPause(proc, RUN, { command: 'rm -rf x' })).toBe('paused');
    expect(await decideOrPause(proc, CHECKS, { kind: 'test', scope: ['a.ts'] })).toBe('paused');
    expect(asked).toEqual([
      { toolName: 'Bash', toolInput: 'git status' },
      { toolName: 'Bash', toolInput: 'rm -rf x' },
      { toolName: 'Bash', toolInput: 'funny_run_checks test a.ts' },
    ]);
  });
});

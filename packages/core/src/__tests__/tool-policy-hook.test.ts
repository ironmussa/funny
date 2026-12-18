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

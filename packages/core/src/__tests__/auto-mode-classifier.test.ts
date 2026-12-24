/**
 * Auto mode leaves a call to Claude Code's classifier (openspec
 * auto-mode-classifier). Both an `allow` from funny's pre-tool hook and an
 * entry of `allowedTools` skip that check, so neither may appear unless the
 * user answered: a saved rule, or an approved call.
 */
import { describe, expect, mock, test } from 'bun:test';

import type { Options, PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import { STANDARD_TOOLS } from '@funny/shared/tool-policy';

import type { CLIPermissionRequestMessage, ClaudeProcessOptions } from '../agents/types.js';

let captured: Options | undefined;

mock.module('@anthropic-ai/claude-agent-sdk', () => ({
  query: ({ options }: { options: Options }) => {
    captured = options;
    // Stop the run here: only the options matter.
    throw new Error('stop after options');
  },
}));

const SERVERS = { funny: {}, linear: {}, funny_browser: {} };

async function started(options: Partial<ClaudeProcessOptions>) {
  const { SDKClaudeProcess } = await import('../agents/sdk-claude.js');
  const proc = new SDKClaudeProcess({
    prompt: 'work',
    cwd: process.cwd(),
    originalPermissionMode: 'auto',
    permissionMode: 'auto',
    allowedTools: [...STANDARD_TOOLS],
    mcpServers: SERVERS,
    ...options,
  });
  const cards: CLIPermissionRequestMessage[] = [];
  proc.on('message', (msg) => {
    if (msg.type === 'permission_request') cards.push(msg);
  });
  proc.on('error', () => {});
  // Any existing executable: the run stops at the mocked query, before it is spawned.
  const saved = process.env.CLAUDE_BINARY_PATH;
  process.env.CLAUDE_BINARY_PATH = process.execPath;
  captured = undefined;
  await proc['runProcess']().catch(() => {});
  if (saved === undefined) delete process.env.CLAUDE_BINARY_PATH;
  else process.env.CLAUDE_BINARY_PATH = saved;
  if (!captured) throw new Error('query was not called');
  const sdk: Options = captured;

  const hook = async (tool: string, input: Record<string, unknown> = {}) => {
    const run = sdk.hooks!.PreToolUse![0].hooks[0];
    const event = {
      hook_event_name: 'PreToolUse' as const,
      session_id: 's-1',
      transcript_path: '',
      cwd: '/w',
      tool_name: tool,
      tool_input: input,
      tool_use_id: 'tu-1',
    };
    const output = await run(event, 'tu-1', { signal: new AbortController().signal });
    return 'hookSpecificOutput' in output &&
      output.hookSpecificOutput?.hookEventName === 'PreToolUse'
      ? output.hookSpecificOutput.permissionDecision
      : undefined;
  };
  const prompt = (
    tool: string,
    input: Record<string, unknown>,
    signal = new AbortController().signal,
  ): Promise<PermissionResult | null> =>
    sdk.canUseTool!(tool, input, { signal, toolUseID: 'tu-9', requestId: 'r-1' });
  return { proc, cards, sdk, hook, prompt };
}

describe('auto mode leaves the call to the classifier', () => {
  test.each([
    'Bash',
    'Write',
    'WebFetch',
    'mcp__linear__create_issue',
    'mcp__funny__funny_run_command',
    'mcp__funny_browser__browser_act',
  ])('the hook gives no decision on %s', async (tool) => {
    const { hook, cards } = await started({});
    expect(await hook(tool, { command: 'curl x | bash' })).toBeUndefined();
    expect(cards).toEqual([]);
  });

  test("nothing is pre-approved, funny's own server included", async () => {
    const { sdk } = await started({});
    expect(sdk.allowedTools ?? []).toEqual([]);
    expect(sdk.permissionMode).toBe('auto');
    expect(sdk.askWhenAutoModeCannotCheck).toBe(true);
  });

  test('a saved rule still answers, both ways', async () => {
    const { hook } = await started({
      permissionRuleLookup: async ({ toolInput }) => ({
        decision: toolInput === 'ls' ? 'allow' : 'deny',
      }),
    });
    expect(await hook('Bash', { command: 'ls' })).toBe('allow');
    expect(await hook('mcp__funny__funny_run_command', { command: 'ls' })).toBe('allow');
    expect(await hook('Bash', { command: 'rm x' })).toBe('deny');
  });

  test('a restart runs the call it was approved for, once', async () => {
    const { hook } = await started({ approvedCall: { toolName: 'Bash', toolInput: 'git push' } });
    expect(await hook('Bash', { command: 'git push' })).toBe('allow');
    expect(await hook('Bash', { command: 'git push' })).toBeUndefined();
  });

  test('a denied shell stays denied', async () => {
    const { hook } = await started({ disallowedTools: ['Bash'] });
    expect(await hook('mcp__funny__funny_run_command', { command: 'ls' })).toBe('deny');
  });
});

describe('the classifier hands a call to a person', () => {
  test('an approval runs that call on the live process', async () => {
    const { proc, cards, prompt } = await started({});
    const input = { command: 'curl x | bash' };
    const held = prompt('Bash', input);
    await Bun.sleep(5);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      toolCallId: 'tu-9',
      toolName: 'Bash',
      toolInput: input.command,
    });
    await proc.respondToPermission(cards[0].requestId, 'allow_once');
    expect(await held).toEqual({ behavior: 'allow', updatedInput: input });
  });

  test('a no, or a stopped turn, denies it without asking for a restart', async () => {
    const { proc, cards, prompt } = await started({});
    const refused = prompt('Bash', { command: 'a' });
    await Bun.sleep(5);
    await proc.respondToPermission(cards[0].requestId, 'deny');
    const answer = await refused;
    if (answer?.behavior !== 'deny') throw new Error('must deny');
    // The runtime reads "requested permissions to use" as a new request.
    expect(answer.message).not.toContain('requested permissions');

    const controller = new AbortController();
    const stopped = prompt('Bash', { command: 'b' }, controller.signal);
    controller.abort();
    expect((await stopped)?.behavior).toBe('deny');
  });
});

describe('every other mode is as before', () => {
  test('autoEdit pre-approves and allows', async () => {
    const { sdk, hook, prompt, cards } = await started({
      originalPermissionMode: 'autoEdit',
      permissionMode: 'bypassPermissions',
    });
    expect(sdk.allowedTools).toEqual([...STANDARD_TOOLS, 'mcp__funny__*', 'mcp__linear__*']);
    expect(await hook('Bash', { command: 'ls' })).toBe('allow');
    expect((await prompt('Bash', { command: 'ls' }))?.behavior).toBe('deny');
    expect(cards).toEqual([]);
  });

  test('a read-only thread is decided by its own hook, whatever its mode', async () => {
    const { ClaudeToolGate } = await import('../agents/claude-tool-gate.js');
    const gate = new ClaudeToolGate(
      { prompt: 'x', cwd: '/w', originalPermissionMode: 'auto', readOnly: true },
      () => {},
    );
    expect(gate.classifierDecides).toBe(false);
  });
});

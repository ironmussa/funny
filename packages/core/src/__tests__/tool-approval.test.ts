/**
 * What the user is asked about before a tool runs, and that an answer reaches
 * the one call its card showed: Claude's pre-tool hook, pi's tool_call event
 * and the LLM API loop.
 */
import { describe, expect, test } from 'bun:test';

import { STANDARD_TOOLS } from '@funny/shared/tool-policy';

import { LLMApiProcess } from '../agents/llm/llm-api-process.js';
import { PiSDKProcess } from '../agents/pi-sdk.js';
import { SDKClaudeProcess } from '../agents/sdk-claude.js';
import { needsApproval, toolsSetToAsk } from '../agents/tool-approval.js';
import type { CLIMessage, CLIPermissionRequestMessage } from '../agents/types.js';

type ProcOptions = ConstructorParameters<typeof SDKClaudeProcess>[0];
type Input = Record<string, unknown>;

function cardsOf(proc: {
  on: (event: 'message', listener: (msg: CLIMessage) => void) => unknown;
}): CLIPermissionRequestMessage[] {
  const cards: CLIPermissionRequestMessage[] = [];
  proc.on('message', (msg) => {
    if (msg.type === 'permission_request') cards.push(msg);
  });
  return cards;
}

const settle = () => Bun.sleep(5);

function claude(options: Partial<ProcOptions>) {
  const proc = new SDKClaudeProcess({
    prompt: 'work',
    cwd: '/work/tree',
    originalPermissionMode: 'confirmEdit',
    allowedTools: [...STANDARD_TOOLS],
    ...options,
  });
  const cards = cardsOf(proc);
  const controller = new AbortController();
  const call = (toolName: string, toolInput: Input = {}, id = 'tu-1') => {
    let decision = 'waiting';
    const done = (proc as any)
      .preToolUseHook({ tool_name: toolName, tool_input: toolInput }, id, controller)
      .then((output: any) => {
        decision = output.hookSpecificOutput.permissionDecision;
        return output.hookSpecificOutput;
      });
    return { done, now: async () => (await settle(), decision) };
  };
  return { proc, cards, call, controller };
}

describe("Claude's hook in an asking mode", () => {
  test.each(['Edit', 'Write', 'Bash', 'NotebookEdit'])(
    'confirmEdit asks about %s although Preferences allow every tool',
    async (tool) => {
      const { call, cards } = claude({});
      expect(await call(tool, { command: 'ls', file_path: '/work/tree/a' }).now()).toBe('waiting');
      expect(cards).toHaveLength(1);
    },
  );

  test('every standard tool set to Ask is asked about, in confirmEdit and ask', async () => {
    for (const mode of ['confirmEdit', 'ask']) {
      for (const tool of STANDARD_TOOLS) {
        const allowed = STANDARD_TOOLS.filter((name) => name !== tool);
        const { call } = claude({
          originalPermissionMode: mode,
          allowedTools: allowed,
          askTools: toolsSetToAsk(allowed, []),
        });
        expect([mode, tool, await call(tool).now()]).toEqual([mode, tool, 'waiting']);
      }
    }
  });

  test('a tool allowed in Preferences that changes nothing runs without asking', async () => {
    const { call, cards } = claude({ mcpServers: { funny: {}, mine: {} } });
    for (const tool of ['Read', 'Grep', 'Task', 'Agent', 'ToolSearch', 'TaskCreate']) {
      expect([tool, await call(tool).now()]).toEqual([tool, 'allow']);
    }
    expect(await call('mcp__funny__funny_read_thread').now()).toBe('allow');
    expect(await call('mcp__mine__x').now()).toBe('allow');
    expect(cards).toEqual([]);
  });

  test.each([
    'mcp__funny_browser__browser_act',
    'mcp__funny_desktop__desktop_launch',
    'mcp__funny_device__device_act',
    'mcp__from_settings__tool',
    'SomeToolOfTomorrow',
  ])('%s is asked about, and only in an asking mode', async (tool) => {
    const servers = { funny_browser: {}, funny_desktop: {}, funny_device: {} };
    for (const mode of ['confirmEdit', 'ask']) {
      const { call } = claude({ originalPermissionMode: mode, mcpServers: servers });
      expect(await call(tool).now()).toBe('waiting');
    }
    const auto = claude({ originalPermissionMode: 'autoEdit', mcpServers: servers });
    expect(await auto.call(tool).now()).toBe('allow');
  });
});

describe('an answer reaches the call its card showed', () => {
  test('approving once runs that call, and the next one asks again', async () => {
    const { proc, call, cards } = claude({});
    const first = call('Bash', { command: 'git status' });
    await settle();
    expect(cards[0]).toMatchObject({
      toolCallId: 'tu-1',
      toolName: 'Bash',
      toolInput: 'git status',
    });
    expect(proc.getPendingPermission(cards[0].requestId)?.toolInput).toBe('git status');
    expect(await proc.respondToPermission(cards[0].requestId, 'allow_once')).toBe(true);
    expect((await first.done).permissionDecision).toBe('allow');

    expect(await call('Bash', { command: 'rm -rf x' }).now()).toBe('waiting');
    expect(await call('Bash', { command: 'git status' }).now()).toBe('waiting');
    // The first card's id answers nothing any more.
    expect(await proc.respondToPermission(cards[0].requestId, 'allow_once')).toBe(false);
  });

  test('parallel calls show one card at a time, each answered on its own', async () => {
    const { proc, call, cards } = claude({});
    const a = call('Bash', { command: 'a' }, 'tu-a');
    const b = call('Bash', { command: 'b' }, 'tu-b');
    await settle();
    expect(cards.map((card) => card.toolInput)).toEqual(['a']);
    await proc.respondToPermission(cards[0].requestId, 'deny');
    expect((await a.done).permissionDecisionReason).toContain('said no');
    expect(await b.now()).toBe('waiting');
    expect(cards.map((card) => card.toolInput)).toEqual(['a', 'b']);
    await proc.respondToPermission(cards[1].requestId, 'allow_always');
    expect((await b.done).permissionDecision).toBe('allow');
  });

  test('a call given up (stop, or the end of its turn) does not run', async () => {
    const { call, controller, proc, cards } = claude({});
    const held = call('Bash', { command: 'a' });
    await settle();
    controller.abort();
    expect((await held.done).permissionDecision).toBe('deny');
    expect(await proc.respondToPermission(cards[0].requestId, 'allow_once')).toBe(false);
  });

  test('a restart runs the call it was approved for once, and no other', async () => {
    const { call } = claude({ approvedCall: { toolName: 'Bash', toolInput: 'git push' } });
    expect(await call('Bash', { command: 'git push --force' }).now()).toBe('waiting');
    expect(await call('Bash', { command: 'git push' }).now()).toBe('allow');
    expect(await call('Bash', { command: 'git push' }).now()).toBe('waiting');
  });

  test('an approved call on a protected path is run by funny: the CLI would refuse it', async () => {
    const ran: unknown[] = [];
    const { proc, call, cards } = claude({
      originalPermissionMode: 'autoEdit',
      allowedTools: ['Read'],
      bypassExecutor: async (query) => {
        ran.push(query.toolInput);
        return { output: 'written' };
      },
    });
    const input = { file_path: '/home/u/.claude/x', content: 'y' };
    const held = call('Write', input);
    await settle();
    expect(ran).toEqual([]);
    await proc.respondToPermission(cards[0].requestId, 'allow_once');
    expect((await held.done).permissionDecisionReason).toBe('written');
    expect(ran).toEqual([input]);
  });

  test('a follow-up on a live process gives the waiting call up instead of queueing behind it', async () => {
    const { proc, call } = claude({ steerable: true });
    // SAFETY: a stand-in for the SDK query a live process holds.
    (proc as any).activeQuery = { close() {} };
    const held = call('Bash', { command: 'a' });
    await settle();
    await (proc as any).sendPrompt('something else');
    expect((await held.done).permissionDecision).toBe('deny');
  });
});

/** The two loops funny drives itself, each reduced to "may this call run?". */
const LOOPS = {
  pi(options: ProcOptions) {
    const proc = new PiSDKProcess(options);
    type PiCall = { toolCallId: string; toolName: string; input: Input };
    let handler: (event: PiCall) => Promise<{ block: boolean } | undefined>;
    (proc as any).gateToolCalls({ on: (_event: string, fn: typeof handler) => (handler = fn) });
    return {
      proc,
      run: async (toolName: string, input: Input) =>
        (await handler({ toolCallId: 'c1', toolName, input })) === undefined,
    };
  },
  'llm-api'(options: ProcOptions) {
    const proc = new LLMApiProcess(options);
    return {
      proc,
      run: async (name: string, input: Input) =>
        (await (proc as any).refusalOf({ id: 'c1', function: { name, arguments: '' } }, input)) ===
        null,
    };
  },
};

describe.each(Object.entries(LOOPS))('%s holds its calls to the mode', (_name, loop) => {
  const start = (mode: string, extra: Partial<ProcOptions> = {}) =>
    loop({ prompt: 'x', cwd: '/w', originalPermissionMode: mode, ...extra });

  test.each(['plan', 'ask'])('%s refuses a command, without a card', async (mode) => {
    const { proc, run } = start(mode);
    const cards = cardsOf(proc);
    expect(await run('bash', { command: 'touch x' })).toBe(false);
    expect(await run('edit', { path: 'a' })).toBe(false);
    expect(await run('read', { path: 'a' })).toBe(true);
    expect(cards).toEqual([]);
  });

  test.each([
    ['allow_once', true],
    ['deny', false],
  ] as const)('confirmEdit waits for the answer: %s', async (decision, runs) => {
    const { proc, run } = start('confirmEdit');
    const cards = cardsOf(proc);
    const held = run('bash', { command: 'touch x' });
    await settle();
    expect(cards[0]).toMatchObject({ toolName: 'Bash', toolInput: 'touch x' });
    await proc.respondToPermission(cards[0].requestId, decision);
    expect(await held).toBe(runs);
  });

  test("a saved rule answers, and funny's own command tool counts as Bash", async () => {
    const { run } = start('confirmEdit', {
      mcpServers: { funny: {} },
      permissionRuleLookup: async ({ toolName, toolInput }) =>
        toolName === 'Bash' && toolInput === 'ls' ? { decision: 'allow' } : { decision: 'deny' },
    });
    expect(await run('bash', { command: 'ls' })).toBe(true);
    expect(await run('mcp__funny__funny_run_command', { command: 'ls' })).toBe(true);
    expect(await run('mcp__funny__funny_run_command', { command: 'rm x' })).toBe(false);
  });

  test.each(['autoEdit', 'bypassPermissions'])('%s runs everything', async (mode) => {
    expect(await start(mode).run('bash', { command: 'rm x' })).toBe(true);
  });

  test('a mode it does not know, or rules it cannot read, ask the user', async () => {
    const failing = async () => {
      throw new Error('the server is away');
    };
    for (const { proc, run } of [
      start('a-mode-of-tomorrow'),
      start('confirmEdit', { permissionRuleLookup: failing }),
    ]) {
      const cards = cardsOf(proc);
      const held = run('bash', { command: 'touch x' });
      await settle();
      expect(cards).toHaveLength(1);
      await proc.respondToPermission(cards[0]!.requestId, 'deny');
      expect(await held).toBe(false);
    }
  });
});

describe('which calls an asking mode stops', () => {
  const asks = (tool: string, allowedTools: string[] | undefined, mode = 'ask') =>
    needsApproval(tool, { mode, allowedTools });

  test("another server's tool is asked about until its own server is allowed", () => {
    const allowed = ['Read', 'mcp__linear__*'];
    expect(asks('mcp__linear__create_issue', allowed)).toBe(false);
    expect(asks('mcp__github__create_issue', allowed)).toBe(true);
    // A server whose name only starts the same is another server.
    expect(asks('mcp__linear_admin__delete_team', allowed)).toBe(true);
    expect(asks('mcp__github__create_issue', ['mcp__github__create_issue'])).toBe(false);
  });

  test('the user pages, desktop and devices are asked about although their server is allowed', () => {
    for (const server of ['funny_browser', 'funny_desktop', 'funny_device']) {
      expect(asks(`mcp__${server}__act`, [`mcp__${server}__*`])).toBe(true);
      expect(asks(`mcp__${server}__act`, [`mcp__${server}__*`], 'confirmEdit')).toBe(true);
      expect(asks(`mcp__${server}__act`, [`mcp__${server}__*`], 'autoEdit')).toBe(false);
    }
  });

  test('a tool nobody listed is asked about; one that only organizes work is not', () => {
    expect(asks('ToolOfTomorrow', ['Read'])).toBe(true);
    expect(asks('TodoWrite', ['Read'])).toBe(false);
    // Without lists there is nothing to compare with.
    expect(asks('ToolOfTomorrow', undefined)).toBe(false);
  });

  test('a sub-agent follows the permission the owner gave under its older name', () => {
    expect(asks('Agent', ['Task'])).toBe(false);
    expect(asks('Agent', ['Read'])).toBe(true);
  });

  test('the tools set to Ask are the standard ones in neither list', () => {
    const [first, second, ...rest] = STANDARD_TOOLS;
    expect(toolsSetToAsk([first!], [second!])).toEqual(rest);
    expect(toolsSetToAsk([first!], undefined)).toEqual([second!, ...rest]);
    expect(toolsSetToAsk(undefined, [second!])).toEqual([]);
  });
});

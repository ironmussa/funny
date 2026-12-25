/**
 * Tests for GrokACPProcess (xAI's Grok Build CLI over ACP).
 *
 * The payloads below are copied from a real `grok agent stdio` 1.0.116 session.
 */

import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

import type { SessionUpdate } from '@agentclientprotocol/sdk/unstable';
import { grokManifest } from '@funny/shared/provider-manifests';

import { authenticateAcpAgent } from '../agents/acp-authenticate.js';
import { GrokACPProcess } from '../agents/grok-acp.js';
import { removeGrokAskPlugin, writeGrokAskPlugin } from '../agents/grok-ask-plugin.js';
import {
  GROK_ASK_USER_METHOD,
  GROK_EXIT_PLAN_METHOD,
  grokAnswer,
  grokPlanDecision,
} from '../agents/grok-interaction.js';
import type { CLIMessage, ClaudeProcessOptions } from '../agents/types.js';

function makeProcess(overrides: Partial<ClaudeProcessOptions> = {}) {
  const proc = new GrokACPProcess({
    prompt: 'test',
    cwd: '/tmp/test',
    model: 'default',
    ...overrides,
  });
  const messages: CLIMessage[] = [];
  proc.on('message', (m: CLIMessage) => messages.push(m));
  return { proc, messages };
}

/** `<tool> <input>` for each tool call shown, and `= <text>` for each result. */
function shown(messages: CLIMessage[]): string[] {
  return messages.flatMap((m) => {
    if (m.type !== 'assistant' && m.type !== 'user') return [];
    const content = m.message.content;
    if (typeof content === 'string') return [content];
    return content.flatMap((block) => {
      if (block.type === 'tool_use') return [`${block.name} ${JSON.stringify(block.input)}`];
      if (block.type === 'tool_result') return [`= ${String(block.content)}`];
      return [];
    });
  });
}

function tool(kind: string, name = kind) {
  return { 'x.ai/tool': { version: 1, name, kind, namespace: 'grok_build' } };
}

function translate(proc: GrokACPProcess, update: SessionUpdate): void {
  proc['translateUpdate'](update);
}

/** The handlers the process registers for Grok's own requests. */
function extensionHandlers(proc: GrokACPProcess) {
  const handlers = new Map<string, (params: unknown) => Promise<unknown>>();
  const app = {
    onRequest(
      method: string,
      schema: { parse: (params: unknown) => unknown },
      handler: (context: { params: unknown }) => Promise<unknown>,
    ) {
      handlers.set(method, async (params) => handler({ params: schema.parse(params) }));
      return app;
    },
  };
  proc['extendClient'](app as never);
  return (method: string, params: unknown) => handlers.get(method)!(params);
}

const QUESTION = {
  sessionId: 's',
  toolCallId: 'call_ask',
  mode: 'default',
  questions: [
    {
      question: 'Which color?',
      options: [
        { label: 'Red', description: 'warm' },
        { label: 'Blue', description: 'cold' },
      ],
    },
    { question: 'Which name?', options: [{ label: 'A', description: '' }] },
  ],
};

describe('GrokACPProcess tool calls', () => {
  test('a listing shows its directory and the listed text', () => {
    const { proc, messages } = makeProcess();
    translate(proc, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_4',
      title: 'list_dir',
      rawInput: { target_directory: 'src' },
      _meta: tool('list', 'list_dir'),
    });
    translate(proc, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_4',
      status: 'completed',
      rawOutput: { type: 'ListDir', Content: { content: '- a.ts', absolute_root_path: '/x' } },
    });
    expect(shown(messages)).toEqual([
      'Glob {"pattern":"*","path":"src","description":"list_dir"}',
      '= - a.ts',
    ]);
  });

  test('an MCP call goes by its server and tool, with the tool input alone', () => {
    const { proc, messages } = makeProcess();
    translate(proc, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_7',
      title: 'use_tool',
      rawInput: { tool_name: 'demo__ping_it', tool_input: { q: 'x' } },
      _meta: tool('use_tool'),
    });
    translate(proc, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_7',
      status: 'completed',
      rawOutput: {
        type: 'MCP',
        tool_name: 'ping_it',
        server_name: 'demo',
        output: { OkayOutput: 'pong' },
      },
    });
    expect(shown(messages)).toEqual(['mcp__demo__ping_it {"q":"x"}', '= pong']);
  });

  test('a command result is its text, not the byte array of rawOutput', () => {
    const { proc, messages } = makeProcess();
    translate(proc, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_0',
      title: 'run_terminal_command',
      rawInput: { variant: 'Bash', command: 'echo hi' },
      _meta: tool('execute', 'run_terminal_command'),
    });
    translate(proc, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_0',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'hi\n' } }],
      rawOutput: { type: 'Bash', output: [104, 105, 10], exit_code: 0 },
    });
    const [call, result] = shown(messages);
    expect(call).toStartWith('Bash {"command":"echo hi"');
    expect(call).not.toContain('variant');
    expect(result).toBe('= hi\n');
  });

  test('a failed call is not repeated from stderr; another error still shows', () => {
    const { proc } = makeProcess();
    expect(proc['parseStderrError']('ERROR tool_error: read_file error: no such file')).toBeNull();
    expect(proc['parseStderrError']('ERROR backend unavailable')).toContain('backend unavailable');
  });
});

describe('GrokACPProcess questions and plans', () => {
  test('a question waits on the card, and the next message answers it', async () => {
    const { proc, messages } = makeProcess();
    const request = extensionHandlers(proc);
    // The call's own event shows nothing: the card stands for it.
    translate(proc, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_ask',
      title: 'ask_user_question',
      rawInput: {},
      _meta: tool('ask_user', 'ask_user_question'),
    });
    expect(messages).toEqual([]);

    const answer = request(GROK_ASK_USER_METHOD, QUESTION);
    await Bun.sleep(0);
    expect(shown(messages)).toHaveLength(1);
    expect(shown(messages)[0]).toStartWith('AskUserQuestion ');

    const text = '[Q1] Which color?\n→ Blue — cold\n\n[Q2] Which name?\n→ Other — Zoe';
    await proc.sendPrompt(text);
    expect(await answer).toEqual({
      outcome: 'accepted',
      answers: { 'Which color?': ['Blue'], 'Which name?': ['Other'] },
      annotations: { 'Which name?': { notes: 'Zoe' } },
    });
    translate(proc, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_ask',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'answered' } }],
    });
    expect(shown(messages).slice(1)).toEqual([`= ${text}`]);
  });

  test('a plan is approved only by the card, any other reply asks for changes', async () => {
    const { proc, messages } = makeProcess();
    const request = extensionHandlers(proc);
    proc['turnRunning'] = true;

    const plan = { sessionId: 's', toolCallId: 'call_plan', planContent: '# Plan' };
    const approved = request(GROK_EXIT_PLAN_METHOD, plan);
    await Bun.sleep(0);
    expect(shown(messages)).toEqual(['ExitPlanMode {"plan":"# Plan"}']);
    await proc.sendPrompt('Plan accepted');
    expect(await approved).toEqual({ outcome: 'approved' });

    expect(grokPlanDecision('Use Rust')).toEqual({ outcome: 'cancelled', feedback: 'Use Rust' });
  });

  // A resumed session repeats the plan request before any prompt: answering it
  // on a card would ask the user twice for a plan they already decided on.
  test('a plan asked again by a resumed session shows no card', async () => {
    const { proc, messages } = makeProcess();
    const request = extensionHandlers(proc);
    const repeated = request(GROK_EXIT_PLAN_METHOD, { toolCallId: 'resume', planContent: 'x' });
    await expect(repeated).rejects.toThrow();
    expect(messages).toEqual([]);
  });

  test('several picks of one question stay apart from the text typed beside them', () => {
    const request = {
      toolCallId: 'c',
      questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }],
    };
    expect(grokAnswer(request, '[Q1] Which?\n→ A — a\n→ B — b\n→ Other — and C')).toEqual({
      outcome: 'accepted',
      answers: { 'Which?': ['A', 'B'] },
      annotations: { 'Which?': { notes: 'and C' } },
    });
    expect(grokAnswer(request, null)).toEqual({ outcome: 'cancelled' });
  });
});

describe('GrokACPProcess permissions', () => {
  const permission = {
    sessionId: 's',
    toolCall: {
      toolCallId: 'call_1',
      kind: 'execute',
      title: 'ls',
      rawInput: { variant: 'Bash', command: 'ls' },
      _meta: tool('execute', 'run_terminal_command'),
    },
    options: [
      { optionId: 'always-allow', name: 'always allow', kind: 'allow_always' },
      { optionId: 'allow-once', name: 'allow once', kind: 'allow_once' },
      { optionId: 'reject-once', name: 'reject once', kind: 'reject_once' },
    ],
  } as never;

  async function decide(decision: 'allow_always' | 'deny') {
    const { proc, messages } = makeProcess({ originalPermissionMode: 'confirmEdit' });
    const outcome = proc['handleRequestPermission'](permission);
    await Bun.sleep(0);
    const card = messages.find((m) => m.type === 'permission_request');
    if (card?.type !== 'permission_request') throw new Error('expected a permission card');
    await proc.respondToPermission(card.requestId, decision);
    return outcome;
  }

  // Grok's own "always" covers every command; funny keeps the narrower rule.
  test('"always allow" answers Grok for this call only', async () => {
    expect(await decide('allow_always')).toEqual({
      outcome: { outcome: 'selected', optionId: 'allow-once' },
    });
  });

  // A bare rejection ends Grok's turn; the message lets it go on without the call.
  test('a denied call carries a message for the agent', async () => {
    expect(await decide('deny')).toEqual({
      outcome: { outcome: 'selected', optionId: 'reject-once' },
      _meta: { followup_message: expect.stringContaining('said no') },
    });
  });

  test('the ask plugin makes Grok ask about commands, edits and MCP calls', async () => {
    const written = await writeGrokAskPlugin();
    const dir = written._unsafeUnwrap();
    const { hooks } = JSON.parse(readFileSync(join(dir, 'hooks', 'hooks.json'), 'utf-8'));
    const [{ matcher, hooks: commands }] = hooks.PreToolUse;
    for (const name of ['run_terminal_command', 'search_replace', 'use_tool']) {
      expect(name).toMatch(new RegExp(`^(${matcher})$`));
    }
    const run = Bun.spawnSync(['sh', '-c', commands[0].command]);
    expect(JSON.parse(run.stdout.toString()).decision).toBe('ask');

    const { proc } = makeProcess();
    proc['askPluginDir'] = dir;
    const args = ['agent', '--no-leader', '--plugin-dir', dir, 'stdio'];
    expect(proc['launchArgs'](grokManifest.spawn.args)).toEqual(args);

    await removeGrokAskPlugin(dir);
    expect(existsSync(dir)).toBe(false);
  });
});

describe('authenticateAcpAgent', () => {
  const methods = { agent: { authenticate: 'authenticate' } } as never;

  test('uses the method the agent names', async () => {
    const calls: unknown[] = [];
    const agent = { request: async (...args: unknown[]) => calls.push(args) } as never;
    const result = await authenticateAcpAgent(grokManifest, agent, methods, {
      defaultAuthMethodId: 'cached_token',
    });
    expect(result.isOk()).toBe(true);
    expect(calls).toEqual([
      ['authenticate', { methodId: 'cached_token', _meta: { headless: true } }],
    ]);
  });

  test('says how to sign in when the agent names none, and opens no login', async () => {
    const calls: unknown[] = [];
    const agent = { request: async (...args: unknown[]) => calls.push(args) } as never;
    const result = await authenticateAcpAgent(grokManifest, agent, methods, {
      defaultAuthMethodId: null,
    });
    expect(result._unsafeUnwrapErr().message).toContain('grok login --device-auth');
    expect(calls).toEqual([]);
  });
});

describe('Grok sessions', () => {
  test.each([undefined, 'sess-1'])('session %p never takes the user always-approve', async (id) => {
    const { proc } = makeProcess({ sessionId: id });
    const calls: Array<{ params: unknown }> = [];
    const agent = {
      request: async (_method: unknown, params: unknown) => {
        calls.push({ params });
        return { sessionId: 'new' };
      },
    };
    const methods = { agent: { session: { new: 'n', load: 'l', resume: 'r' } } };
    await proc['openSession'](agent as never, methods as never, [], true, true);
    expect(calls).toEqual([
      { params: expect.objectContaining({ _meta: { yoloMode: false, autoMode: false } }) },
    ]);
  });
});

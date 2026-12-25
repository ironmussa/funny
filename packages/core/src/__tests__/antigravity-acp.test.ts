/**
 * Tests for AntigravityACPProcess (Google's `agy` CLI over ACP).
 *
 * The update shapes below are copied from a real `agy acp` 1.5.14 session:
 * agy names its tools `run_command` / `read_file` / `edit_file` / `write_file`
 * and uses PascalCase arguments (`CommandLine`, `Path`).
 */

import { describe, expect, test } from 'bun:test';

import type { SessionUpdate } from '@agentclientprotocol/sdk/unstable';

import { AntigravityACPProcess } from '../agents/antigravity-acp.js';
import { extractACPAccountInfo } from '../agents/generic-acp-helpers.js';
import type { CLIMessage } from '../agents/types.js';

function makeProcess(
  overrides: Partial<ConstructorParameters<typeof AntigravityACPProcess>[0]> = {},
): { proc: AntigravityACPProcess; messages: CLIMessage[] } {
  const proc = new AntigravityACPProcess({
    prompt: 'test',
    cwd: '/tmp/test',
    model: 'default',
    ...overrides,
  });
  const messages: CLIMessage[] = [];
  proc.on('message', (m: CLIMessage) => messages.push(m));
  return { proc, messages };
}

function translate(proc: AntigravityACPProcess, update: SessionUpdate): void {
  proc['translateUpdate'](update);
}

function firstToolUse(messages: CLIMessage[]) {
  const m = messages[0];
  if (m?.type !== 'assistant') throw new Error('expected an assistant message');
  const block = m.message.content[0];
  if (block.type !== 'tool_use') throw new Error('expected a tool_use block');
  return block;
}

/** A fake ACP agent that records every request it receives. */
function fakeAgent() {
  const calls: Array<{ method: unknown; params: unknown }> = [];
  const agent = {
    request: async (method: unknown, params: unknown) => {
      calls.push({ method, params });
      return {};
    },
  };
  const methods = { agent: { session: { setMode: 'session/set_mode' } } };
  return { agent, methods, calls };
}

describe('AntigravityACPProcess spawn command', () => {
  test('launches `agy acp` without gemini-cli flags', () => {
    const { proc } = makeProcess({
      model: 'gemini-4-neon-high',
      originalPermissionMode: 'autoEdit',
    });
    const { command, args } = proc['resolveCommand']();
    expect(command).toBe('agy');
    expect(args).toEqual(['acp']);
  });

  // Google supports third-party clients only through the official `agy acp`
  // runtime talking to Google's own endpoint. Never present funny as another
  // client or point agy at another backend: that is the OAuth-shim pattern
  // that gets Google accounts suspended.
  test('never overrides the user agent or the Cloud Code endpoint', () => {
    const { proc } = makeProcess({ model: 'default' });
    const { args } = proc['resolveCommand']();
    const forbidden =
      /override_user_agent|override-user-agent|cloud_code_endpoint|cloud-code-endpoint/;
    expect(args.some((a: string) => forbidden.test(a))).toBe(false);
  });
});

describe('AntigravityACPProcess model and mode selection', () => {
  test('selects the model with session/set_model', async () => {
    const { proc } = makeProcess({ model: 'gemini-3.8-flash-low' });
    proc['activeSessionId'] = 'sess-1';
    const { agent, methods, calls } = fakeAgent();

    await proc['applyModelSelection'](agent as never, methods as never);

    expect(calls).toEqual([
      {
        method: 'session/set_model',
        params: { sessionId: 'sess-1', modelId: 'gemini-3.8-flash-low' },
      },
    ]);
  });

  test('leaves the configured default model alone', async () => {
    const { proc } = makeProcess({ model: 'default' });
    proc['activeSessionId'] = 'sess-1';
    const { agent, methods, calls } = fakeAgent();

    await proc['applyModelSelection'](agent as never, methods as never);

    expect(calls).toEqual([]);
  });

  test.each([
    ['plan', 'plan'],
    ['ask', 'default'],
    ['confirmEdit', 'default'],
    ['autoEdit', 'default'],
  ] as const)('funny %s sets agy mode %s', async (funnyMode, agyMode) => {
    const { proc } = makeProcess({ originalPermissionMode: funnyMode });
    proc['activeSessionId'] = 'sess-1';
    const { agent, methods, calls } = fakeAgent();

    await proc['applySessionMode'](agent as never, methods as never, false);

    expect(calls).toEqual([
      { method: 'session/set_mode', params: { sessionId: 'sess-1', modeId: agyMode } },
    ]);
  });

  test('autoEdit approves agy permission requests without asking the user', async () => {
    const { proc } = makeProcess({ originalPermissionMode: 'autoEdit' });
    const outcome = await proc['handleRequestPermission']({
      sessionId: 'sess-1',
      toolCall: {
        toolCallId: 'call-1',
        kind: 'execute',
        title: 'ls',
        rawInput: { CommandLine: 'ls' },
      },
      options: [
        { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
        { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
      ],
    } as never);

    expect(outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });
  });
});

/** An agy `run_command` permission request offering every ACP option kind. */
function runCommandPermission(
  options = [
    { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
    { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
    { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
  ],
) {
  return {
    sessionId: 'sess-1',
    toolCall: {
      toolCallId: 'call-1',
      kind: 'execute',
      title: 'echo hi',
      rawInput: { CommandLine: 'echo hi' },
    },
    options,
  } as never;
}

/** The card the process shows, once it has checked the saved rules. */
async function permissionCard(messages: CLIMessage[]) {
  await Bun.sleep(0);
  const card = messages.find((m) => m.type === 'permission_request');
  if (card?.type !== 'permission_request') throw new Error('expected a permission card');
  return card;
}

describe('AntigravityACPProcess permission requests', () => {
  test('asks on a structured card and answers the live request with the user decision', async () => {
    const { proc, messages } = makeProcess({ originalPermissionMode: 'ask' });
    const outcome = proc['handleRequestPermission'](runCommandPermission());
    const card = await permissionCard(messages);

    expect(card).toMatchObject({
      toolCallId: 'call-1',
      toolName: 'Bash',
      toolInput: 'echo hi',
      canAlwaysAllow: true,
      canDeny: true,
    });
    // No synthetic "not granted" tool result: the old restart-based approval.
    expect(messages.some((m) => m.type === 'user')).toBe(false);
    expect(proc.getPendingPermission(card.requestId)).toEqual({
      toolName: 'Bash',
      toolInput: 'echo hi',
    });

    expect(await proc.respondToPermission(card.requestId, 'allow_once')).toBe(true);
    expect(await outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });
    expect(proc.getPendingPermission(card.requestId)).toBeUndefined();
    expect(await proc.respondToPermission(card.requestId, 'allow_once')).toBe(false);
  });

  test.each([
    ['deny', 'deny'],
    ['allow_always', 'always'],
  ] as const)('%s selects the agent option %s', async (decision, optionId) => {
    const { proc, messages } = makeProcess({ originalPermissionMode: 'ask' });
    const outcome = proc['handleRequestPermission'](runCommandPermission());

    await proc.respondToPermission((await permissionCard(messages)).requestId, decision);

    expect(await outcome).toEqual({ outcome: { outcome: 'selected', optionId } });
  });

  test('allow_always falls back to allow once when the agent offers no always option', async () => {
    const { proc, messages } = makeProcess({ originalPermissionMode: 'ask' });
    const outcome = proc['handleRequestPermission'](
      runCommandPermission([{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }]),
    );
    const card = await permissionCard(messages);
    expect(card.canDeny).toBe(false);

    await proc.respondToPermission(card.requestId, 'allow_always');

    expect(await outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });
  });

  test('stopping the agent cancels the request it waits on', async () => {
    const { proc } = makeProcess({ originalPermissionMode: 'ask' });
    const outcome = proc['handleRequestPermission'](runCommandPermission());

    await proc.kill();

    expect(await outcome).toEqual({ outcome: { outcome: 'cancelled' } });
  });

  test('shows one card at a time: the next request waits until the shown one is answered', async () => {
    const { proc, messages } = makeProcess({ originalPermissionMode: 'ask' });
    const first = proc['handleRequestPermission'](runCommandPermission());
    const second = proc['handleRequestPermission'](runCommandPermission());
    await Bun.sleep(0);
    const cards = () => messages.filter((m) => m.type === 'permission_request');
    expect(cards()).toHaveLength(1);
    const [shown] = cards();
    if (shown?.type !== 'permission_request') throw new Error('expected a card');

    expect(await proc.respondToPermission(shown.requestId, 'deny')).toBe(true);
    expect(await first).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } });
    expect(cards()).toHaveLength(2);
    const next = cards()[1];
    if (next?.type !== 'permission_request') throw new Error('expected a card');

    expect(await proc.respondToPermission(next.requestId, 'allow_once')).toBe(true);
    expect(await second).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });
  });

  test('a request cancelled while its saved rule is looked up shows no card', async () => {
    let finishLookup: (value: null) => void = () => {};
    const { proc, messages } = makeProcess({
      originalPermissionMode: 'ask',
      permissionRuleLookup: () =>
        new Promise<null>((resolve) => {
          finishLookup = resolve;
        }),
    } as never);
    const outcome = proc['handleRequestPermission'](runCommandPermission());

    await proc.kill();
    finishLookup(null);

    expect(await outcome).toEqual({ outcome: { outcome: 'cancelled' } });
    expect(messages.some((m) => m.type === 'permission_request')).toBe(false);
  });

  test('a saved allow rule answers without a card', async () => {
    const { proc, messages } = makeProcess({
      originalPermissionMode: 'ask',
      permissionRuleLookup: async () => ({ decision: 'allow' }),
    } as never);

    const outcome = await proc['handleRequestPermission'](runCommandPermission());

    expect(outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });
    expect(messages.some((m) => m.type === 'permission_request')).toBe(false);
  });
});

describe('AntigravityACPProcess.translateUpdate', () => {
  test('run_command shows its CommandLine as the Bash command', () => {
    const { proc, messages } = makeProcess();

    translate(proc, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call-ls',
      kind: 'execute',
      title: 'ls -la .',
      status: 'in_progress',
      rawInput: { CommandLine: 'ls -la .', WaitMsBeforeAsync: 5000, toolSummary: 'List directory' },
    });

    const block = firstToolUse(messages);
    expect(block.name).toBe('Bash');
    expect(block.input).toMatchObject({ command: 'ls -la .' });
  });

  test('read_file takes the file path from its Path argument', () => {
    const { proc, messages } = makeProcess();

    translate(proc, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call-read',
      kind: 'read',
      title: 'File a.txt',
      status: 'in_progress',
      rawInput: { Path: '/repo/a.txt' },
    });

    const block = firstToolUse(messages);
    expect(block.name).toBe('Read');
    expect(block.input).toMatchObject({ file_path: '/repo/a.txt' });
  });

  test('edit_file renders an inline diff from the diff content block', () => {
    const { proc, messages } = makeProcess();

    translate(proc, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call-edit',
      kind: 'edit',
      title: 'File a.txt',
      status: 'completed',
      locations: [{ path: '/repo/a.txt' }],
      rawInput: { Path: '/repo/a.txt', Target: 'hello world', Replacement: 'hello there' },
      rawOutput: {},
      content: [
        {
          type: 'diff',
          path: '/repo/a.txt',
          oldText: 'hello world\n',
          newText: 'hello there\n',
        },
      ],
    });

    const block = firstToolUse(messages);
    expect(block.name).toBe('Edit');
    expect(block.input).toMatchObject({
      file_path: '/repo/a.txt',
      old_string: 'hello world\n',
      new_string: 'hello there\n',
    });
  });

  test('in-progress edit_file populates old_string and new_string from Target and Replacement', () => {
    const { proc, messages } = makeProcess();

    translate(proc, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call-edit-raw',
      kind: 'edit',
      title: 'File a.txt',
      status: 'in_progress',
      locations: [{ path: '/repo/a.txt' }],
      rawInput: { Path: '/repo/a.txt', Target: 'hello world', Replacement: 'hello there' },
    });

    const block = firstToolUse(messages);
    expect(block.name).toBe('Edit');
    expect(block.input).toMatchObject({
      file_path: '/repo/a.txt',
      old_string: 'hello world',
      new_string: 'hello there',
    });
  });

  test('in-progress write_file populates new_string from Content', () => {
    const { proc, messages } = makeProcess();

    translate(proc, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call-write-raw',
      kind: 'edit',
      title: 'Write a.txt',
      status: 'in_progress',
      locations: [{ path: '/repo/a.txt' }],
      rawInput: { Path: '/repo/a.txt', Content: 'export const x = 1;\n', Overwrite: true },
    });

    const block = firstToolUse(messages);
    expect(block.name).toBe('Edit');
    expect(block.input).toMatchObject({
      file_path: '/repo/a.txt',
      new_string: 'export const x = 1;\n',
    });
  });

  test('defers an in-progress edit without diff text until tool_call_update delivers the diff', () => {
    const { proc, messages } = makeProcess();

    translate(proc, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call-edit-deferred',
      kind: 'edit',
      title: 'File a.txt',
      status: 'in_progress',
      locations: [{ path: '/repo/a.txt' }],
      rawInput: {},
    });
    expect(messages).toHaveLength(0);

    translate(proc, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-edit-deferred',
      status: 'completed',
      content: [
        {
          type: 'diff',
          path: '/repo/a.txt',
          oldText: 'before\n',
          newText: '',
        },
      ],
    });

    const block = firstToolUse(messages);
    expect(block.name).toBe('Edit');
    expect(block.input).toMatchObject({
      file_path: '/repo/a.txt',
      old_string: 'before\n',
      new_string: '',
    });
  });

  test('still emits a deferred edit at completion when only file_path was provided', () => {
    const { proc, messages } = makeProcess();

    translate(proc, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call-edit-path-only',
      kind: 'edit',
      title: 'File a.txt',
      status: 'in_progress',
      locations: [{ path: '/repo/a.txt' }],
      rawInput: {},
    });
    expect(messages).toHaveLength(0);

    translate(proc, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-edit-path-only',
      status: 'completed',
      rawOutput: 'Edited',
    });

    const block = firstToolUse(messages);
    expect(block.name).toBe('Edit');
    expect(block.input).toMatchObject({ file_path: '/repo/a.txt' });
  });

  test('normalizes eager MCP tool calls to mcp__<server>__<tool> and omits fallback title on empty completion', () => {
    const { proc, messages } = makeProcess({
      mcpServers: {
        funny: { type: 'http', url: 'http://127.0.0.1:9/mcp/funny' },
        funny_browser: { type: 'http', url: 'http://127.0.0.1:9/mcp/funny_browser' },
        'coplay-mcp': { type: 'http', url: 'http://127.0.0.1:9/mcp/coplay-mcp' },
      },
    });

    translate(proc, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call-check',
      name: 'mcp_funny_funny_run_checks',
      kind: 'other',
      title: 'Run mcp_funny_funny_run_checks',
      status: 'in_progress',
      rawInput: { kind: 'test', scope: ['src/a.test.ts'], toolSummary: 'Run tests' },
    } as never);

    translate(proc, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-check',
      name: 'mcp_funny_funny_run_checks',
      kind: 'other',
      title: 'Run mcp_funny_funny_run_checks',
      status: 'completed',
      rawInput: { kind: 'test', scope: ['src/a.test.ts'], toolSummary: 'Run tests' },
    } as never);

    const block = firstToolUse(messages);
    expect(block.name).toBe('mcp__funny__funny_run_checks');
    expect(block.input).toEqual({
      kind: 'test',
      scope: ['src/a.test.ts'],
      toolSummary: 'Run tests',
    });

    const resultMsg = messages[1];
    expect(resultMsg?.type).toBe('user');
    if (resultMsg?.type === 'user') {
      const res = resultMsg.message.content[0];
      expect(res).toMatchObject({ type: 'tool_result', tool_use_id: 'call-check', content: '' });
    }

    // Longest-prefix server match (`funny_browser` wins over `funny`) and hyphenated server name.
    translate(proc, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call-browser',
      name: 'mcp_funny_browser_browser_open',
      kind: 'other',
      title: 'Run mcp_funny_browser_browser_open',
      status: 'in_progress',
      rawInput: { url: 'http://localhost:3000' },
    } as never);
    translate(proc, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call-coplay',
      name: 'mcp_coplay_mcp_list_files',
      kind: 'other',
      title: 'Run mcp_coplay_mcp_list_files',
      status: 'in_progress',
      rawInput: {},
    } as never);

    const browserMsg = messages[2];
    const coplayMsg = messages[3];
    expect(browserMsg?.type === 'assistant' && browserMsg.message.content[0]).toMatchObject({
      type: 'tool_use',
      name: 'mcp__funny_browser__browser_open',
      input: { url: 'http://localhost:3000' },
    });
    expect(coplayMsg?.type === 'assistant' && coplayMsg.message.content[0]).toMatchObject({
      type: 'tool_use',
      name: 'mcp__coplay-mcp__list_files',
      input: {},
    });
  });

  test('normalizes lazy call_mcp_tool wrapper and unwraps Arguments', () => {
    const { proc, messages } = makeProcess();

    translate(proc, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call-lazy',
      name: 'call_mcp_tool',
      kind: 'execute',
      title: 'MCP Tool list-deployments',
      status: 'in_progress',
      rawInput: {
        ServerName: 'railway',
        ToolName: 'list-deployments',
        Arguments: { serviceId: 'svc-1' },
      },
    } as never);

    const block = firstToolUse(messages);
    expect(block.name).toBe('mcp__railway__list-deployments');
    expect(block.input).toEqual({ serviceId: 'svc-1' });
  });
});

describe('extractACPAccountInfo', () => {
  test('extracts nested account fields from ACP _meta', () => {
    expect(
      extractACPAccountInfo({
        account: { email: 'dev@google.com', org: 'Google', tier: 'pro' },
      }),
    ).toEqual({
      email: 'dev@google.com',
      organization: 'Google',
      subscriptionType: 'pro',
    });
  });

  test('returns null when _meta has no account fields', () => {
    expect(extractACPAccountInfo(undefined)).toBeNull();
    expect(extractACPAccountInfo({ version: '1.5.14' })).toBeNull();
  });
});

describe('AntigravityACPProcess session/resume', () => {
  const sessionMethods = {
    agent: {
      session: {
        resume: 'session/resume',
        load: 'session/load',
        new: 'session/new',
      },
    },
  };

  test('prefers session/resume over session/load when the agent supports resume', async () => {
    const { proc } = makeProcess({ sessionId: 'sess-agy-1' });
    const calls: Array<{ method: unknown; params: unknown }> = [];
    const agent = {
      request: async (method: unknown, params: unknown) => {
        calls.push({ method, params });
        return {
          configOptions: [
            {
              id: 'thought_level',
              name: 'Thought Level',
              category: 'thought_level',
              type: 'select',
              currentValue: 'medium',
              options: [
                { value: 'low', name: 'Low' },
                { value: 'medium', name: 'Medium' },
                { value: 'high', name: 'High' },
              ],
            },
          ],
          _meta: { account: { email: 'dev@google.com', tier: 'pro' } },
        };
      },
    };

    const result = await proc['openSession'](
      agent as never,
      sessionMethods as never,
      [],
      true,
      true,
    );

    expect(calls).toEqual([
      {
        method: 'session/resume',
        params: { sessionId: 'sess-agy-1', cwd: '/tmp/test', mcpServers: [] },
      },
    ]);
    expect(result).toEqual({
      isResume: true,
      sessionAccount: { email: 'dev@google.com', subscriptionType: 'pro' },
    });
    expect(proc['activeSessionId']).toBe('sess-agy-1');
    expect(proc['sessionOptions']['thoughtLevel']?.configId).toBe('thought_level');
  });

  test('falls back to session/load when resume is unsupported', async () => {
    const { proc } = makeProcess({ sessionId: 'sess-agy-2' });
    const calls: Array<{ method: unknown; params: unknown }> = [];
    const agent = {
      request: async (method: unknown, params: unknown) => {
        calls.push({ method, params });
        return {};
      },
    };

    const result = await proc['openSession'](
      agent as never,
      sessionMethods as never,
      [],
      true,
      false,
    );

    expect(calls).toEqual([
      {
        method: 'session/load',
        params: { sessionId: 'sess-agy-2', cwd: '/tmp/test', mcpServers: [] },
      },
    ]);
    expect(result.isResume).toBe(true);
    expect(proc['activeSessionId']).toBe('sess-agy-2');
  });

  test('opens a fresh session/new when no sessionId is provided', async () => {
    const { proc } = makeProcess();
    const calls: Array<{ method: unknown; params: unknown }> = [];
    const agent = {
      request: async (method: unknown, params: unknown) => {
        calls.push({ method, params });
        return { sessionId: 'sess-fresh-1' };
      },
    };

    const result = await proc['openSession'](
      agent as never,
      sessionMethods as never,
      [],
      true,
      true,
    );

    expect(calls).toEqual([
      {
        method: 'session/new',
        params: { cwd: '/tmp/test', mcpServers: [] },
      },
    ]);
    expect(result.isResume).toBe(false);
    expect(proc['activeSessionId']).toBe('sess-fresh-1');
  });
});

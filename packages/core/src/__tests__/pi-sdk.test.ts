import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { delimiter, join } from 'path';

import type { ClaudeProcessOptions, CLIMessage } from '../agents/types.js';
import { firstContentBlock, firstTextAt } from './helpers/test-helpers.js';

const { availableModels } = (() => ({
  availableModels: [
    { provider: 'anthropic', id: 'claude-opus-4-5', name: 'Claude Opus 4.5' },
    { provider: 'openai-codex', id: 'gpt-5.5', name: 'GPT-5.5' },
  ],
}))();

// The package itself, copied before the mock below replaces it.
const realPi = { ...(await import('@earendil-works/pi-coding-agent')) };

mock.module('@earendil-works/pi-coding-agent', () => ({
  getAgentDir: () => '/tmp/pi-agent',
  ModelRuntime: {
    create: async () => ({
      getAvailable: async () => availableModels,
      getModels: () => availableModels,
      getModel: (provider: string, id: string) =>
        availableModels.find((m) => m.provider === provider && m.id === id),
      settleCredentialWrites: async () => {},
    }),
  },
  SettingsManager: { create: () => ({}) },
  SessionManager: {
    list: async () => [],
    create: () => ({ getSessionId: () => 'pi-session' }),
  },
  createAgentSession: vi.fn(),
}));

import {
  discoverPiModels,
  PiSDKProcess,
  resolveRequestedModel,
  resolvePiExtensionPaths,
  resolvePiTools,
} from '../agents/pi-sdk.js';

function makeProcess(): { proc: PiSDKProcess; messages: CLIMessage[] } {
  const proc = new PiSDKProcess({
    prompt: 'hello',
    cwd: '/tmp/work',
    model: 'default',
  });
  const messages: CLIMessage[] = [];
  proc.on('message', (msg) => messages.push(msg));
  return { proc, messages };
}

describe('PiSDKProcess event translation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('translates text deltas into accumulated assistant text', () => {
    const { proc, messages } = makeProcess();

    proc['handleSessionEvent']({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'Hola' },
    });
    proc['handleSessionEvent']({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: ' mundo' },
    });

    expect(messages).toHaveLength(2);
    expect(firstTextAt(messages, 1)).toBe('Hola mundo');
  });

  test('translates thinking deltas into a Think tool card before text', () => {
    const { proc, messages } = makeProcess();

    proc['handleSessionEvent']({
      type: 'message_update',
      assistantMessageEvent: { type: 'thinking_delta', delta: 'Plan breve' },
    });
    proc['handleSessionEvent']({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'Listo' },
    });

    expect(firstContentBlock(messages, 0)).toMatchObject({
      type: 'tool_use',
      name: 'Think',
      input: { content: 'Plan breve' },
    });
    expect(firstContentBlock(messages, 1)).toMatchObject({
      type: 'tool_result',
      content: 'Plan breve',
    });
    expect(firstTextAt(messages, 2)).toBe('Listo');
  });

  test('translates tool start/end into tool_use and tool_result', () => {
    const { proc, messages } = makeProcess();

    proc['handleSessionEvent']({
      type: 'tool_execution_start',
      toolCallId: 'tool-1',
      toolName: 'read',
      args: { path: 'README.md' },
    });
    proc['handleSessionEvent']({
      type: 'tool_execution_end',
      toolCallId: 'tool-1',
      toolName: 'read',
      result: { content: [{ type: 'text', text: 'contents' }] },
      isError: false,
    });

    expect(firstContentBlock(messages, 0)).toMatchObject({
      type: 'tool_use',
      id: 'tool-1',
      name: 'Read',
      input: { path: 'README.md', file_path: 'README.md' },
    });
    expect(firstContentBlock(messages, 1)).toMatchObject({
      type: 'tool_result',
      tool_use_id: 'tool-1',
      content: 'contents',
    });
  });

  test('normalizes codex-style shell tool calls for client tool cards', () => {
    const { proc, messages } = makeProcess();

    proc['handleSessionEvent']({
      type: 'message_update',
      assistantMessageEvent: {
        type: 'toolcall_end',
        toolCall: {
          id: 'shell-1',
          name: 'shell',
          arguments: {
            cmd: 'sed -n "1,20p" package.json',
            cwd: '/tmp/work',
          },
        },
      },
    });

    expect(firstContentBlock(messages, 0)).toMatchObject({
      type: 'tool_use',
      id: 'shell-1',
      name: 'Bash',
      input: {
        cmd: 'sed -n "1,20p" package.json',
        command: 'sed -n "1,20p" package.json',
        cwd: '/tmp/work',
        workdir: '/tmp/work',
      },
    });
  });

  test("gives a card the timeout of pi's shell in milliseconds", () => {
    const { proc, messages } = makeProcess();
    const args = { command: 'bun test', timeout: 30 };

    proc['handleSessionEvent']({
      type: 'tool_execution_start',
      toolCallId: 'bash-1',
      toolName: 'bash',
      args,
    });

    expect(firstContentBlock(messages, 0)).toMatchObject({
      name: 'Bash',
      input: { command: 'bun test', timeout: 30_000 },
    });
    // The tool itself still runs with pi's own value.
    expect(args.timeout).toBe(30);
  });
});

describe('discoverPiModels', () => {
  test('returns SDK registry models and GPT-5.6 compatibility entries', async () => {
    const result = await discoverPiModels();

    expect(result).toEqual({
      ok: true,
      models: [
        { modelId: 'anthropic/claude-opus-4-5', name: 'Claude Opus 4.5' },
        { modelId: 'openai-codex/gpt-5.5', name: 'GPT-5.5' },
        { modelId: 'openai-codex/gpt-5.6-sol', name: 'GPT-5.6 Sol' },
        { modelId: 'openai-codex/gpt-5.6-terra', name: 'GPT-5.6 Terra' },
        { modelId: 'openai-codex/gpt-5.6-luna', name: 'GPT-5.6 Luna' },
      ],
      currentModelId: null,
    });
  });

  test("resolves the GPT-5.6 alias and variants through Pi's OpenAI transport", async () => {
    const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
    const registry = await ModelRuntime.create();

    expect(resolveRequestedModel(registry, 'openai-codex/gpt-5.6')).toMatchObject({
      provider: 'openai-codex',
      id: 'gpt-5.6-sol',
      contextWindow: 1_050_000,
      maxTokens: 128_000,
      thinkingLevelMap: {
        off: 'none',
        low: 'low',
        medium: 'medium',
        high: 'high',
        xhigh: 'max',
      },
      cost: { input: 5, output: 30 },
    });
    expect(resolveRequestedModel(registry, 'openai-codex/gpt-5.6-terra')).toMatchObject({
      provider: 'openai-codex',
      id: 'gpt-5.6-terra',
      cost: { input: 2.5, output: 15 },
    });
  });
});

describe('resolvePiExtensionPaths', () => {
  const original = process.env.FUNNY_PI_EXTENSION_PATHS;

  afterEach(() => {
    if (original === undefined) delete process.env.FUNNY_PI_EXTENSION_PATHS;
    else process.env.FUNNY_PI_EXTENSION_PATHS = original;
  });

  test('resolves a sibling extension directory from an ancestor of cwd', () => {
    const root = mkdtempSync(join(tmpdir(), 'funny-pi-ext-'));
    try {
      const repo = join(root, 'funny');
      const cwd = join(repo, 'packages', 'runtime');
      const extension = join(root, 'pi-harness');
      mkdirSync(cwd, { recursive: true });
      mkdirSync(extension, { recursive: true });
      writeFileSync(
        join(extension, 'package.json'),
        JSON.stringify({ pi: { extensions: ['./index.ts'] } }),
      );
      writeFileSync(join(extension, 'index.ts'), 'export default function extension() {}');
      process.env.FUNNY_PI_EXTENSION_PATHS = '../pi-harness';

      expect(resolvePiExtensionPaths(cwd)).toEqual([join(extension, 'index.ts')]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('keeps explicit extension entry files unchanged after resolving them', () => {
    const root = mkdtempSync(join(tmpdir(), 'funny-pi-ext-file-'));
    try {
      const entry = join(root, 'index.ts');
      writeFileSync(entry, 'export default function extension() {}');
      process.env.FUNNY_PI_EXTENSION_PATHS = entry;

      expect(resolvePiExtensionPaths(root)).toEqual([entry]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('resolvePiTools', () => {
  test('maps Funny permission tool names to Pi and codex harness tool names', () => {
    expect(resolvePiTools(['Read', 'Bash', 'Edit', 'TodoWrite'], undefined)).toEqual([
      'read',
      'view_image',
      'bash',
      'shell',
      'shell_command',
      'exec_command',
      'write_stdin',
      'edit',
      'apply_patch',
      'update_plan',
    ]);
  });

  test('filters mapped tools when a deny-list is provided', () => {
    expect(resolvePiTools(['Read', 'Bash', 'Edit'], ['Bash', 'Edit'])).toEqual([
      'read',
      'view_image',
    ]);
  });

  test('leaves tools unspecified when no allow-list or deny-list is provided', () => {
    expect(resolvePiTools(undefined, undefined)).toBeUndefined();
    expect(resolvePiTools([], undefined)).toBeUndefined();
  });
});

describe("pi's shell environment", () => {
  type PiSession = Awaited<ReturnType<typeof realPi.createAgentSession>>['session'];

  const RUNNER_ENV = {
    PORT: '5002',
    VITE_PORT: '5173',
    RUNNER_AUTH_SECRET: 'runner-secret',
    PI_SHELL_TEST_INHERITED: 'inherited',
  };
  let root = '';
  let original: NodeJS.ProcessEnv = {};

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'funny-pi-shell-'));
    original = { ...process.env };
    Object.assign(process.env, RUNNER_ENV, { PI_CODING_AGENT_DIR: join(root, 'agent') });
    delete process.env.FUNNY_PI_EXTENSION_PATHS;
    mkdirSync(join(root, 'agent'));
    mkdirSync(join(root, 'work'));
  });

  afterEach(() => {
    for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
    Object.assign(process.env, original);
    rmSync(root, { recursive: true, force: true });
  });

  /** Runs `use` with the real pi session that funny's process creates. */
  async function withPiSession(
    options: Partial<ClaudeProcessOptions>,
    use: (session: PiSession, proc: PiSDKProcess) => Promise<void>,
  ): Promise<void> {
    const pi = await import('@earendil-works/pi-coding-agent');
    const mocked = { ...pi };
    const created = Promise.withResolvers<PiSession>();
    mock.module('@earendil-works/pi-coding-agent', () => ({
      ...realPi,
      createAgentSession: async (input: Parameters<typeof realPi.createAgentSession>[0]) => {
        const result = await realPi.createAgentSession(input);
        // The test runs the tools itself: no model is asked.
        result.session.prompt = async () => {};
        created.resolve(result.session);
        return result;
      },
    }));
    const proc = new PiSDKProcess({ prompt: 'hello', cwd: join(root, 'work'), ...options });
    proc.on('error', created.reject);
    const exited = new Promise((resolve) => proc.on('exit', resolve));
    try {
      proc.start();
      await use(await created.promise, proc);
    } finally {
      await proc.kill();
      await exited;
      mock.module('@earendil-works/pi-coding-agent', () => mocked);
    }
  }

  /** What `command` prints in the session's shell tool. */
  async function runBash(session: PiSession, command: string): Promise<string> {
    const bash = session.agent.state.tools.find((tool) => tool.name === 'bash');
    if (!bash) throw new Error('the session has no bash tool');
    const result = await bash.execute('call-1', { command });
    const [block] = result.content;
    return block?.type === 'text' ? block.text.trim() : '';
  }

  const PRINT = 'echo "[$PORT][$VITE_PORT][$RUNNER_AUTH_SECRET][$PI_SHELL_TEST_INHERITED]"';

  test("a command sees the agent's PORT, never funny's ports and secrets", async () => {
    await withPiSession({ env: { PORT: '4174' } }, async (session) => {
      expect(await runBash(session, PRINT)).toBe('[4174][][][inherited]');
    });
    // The runner keeps its own environment.
    expect(process.env).toMatchObject(RUNNER_ENV);
  });

  test('a command sees no PORT when the agent has none', async () => {
    await withPiSession({}, async (session) => {
      expect(await runBash(session, 'echo "[${PORT-unset}]"')).toBe('[unset]');
    });
  });

  test("keeps pi's bin folder, session variables and shell settings", async () => {
    const settings = { shellPath: '/bin/sh', shellCommandPrefix: 'PREFIX=from-settings' };
    writeFileSync(join(root, 'agent', 'settings.json'), JSON.stringify(settings));

    await withPiSession({ env: { PORT: '4174' } }, async (session) => {
      const output = await runBash(session, 'echo "$PREFIX|$0|$PI_SESSION_ID|$PATH"');
      const [prefix, shell, sessionId, path] = output.split('|');
      expect({ prefix, shell, sessionId }).toEqual({
        prefix: 'from-settings',
        shell: '/bin/sh',
        sessionId: session.sessionId,
      });
      expect(path?.split(delimiter)).toContain(join(root, 'agent', 'bin'));
    });
  });

  test('a disallowed Bash stays unavailable', async () => {
    await withPiSession({ disallowedTools: ['Bash'] }, async (session) => {
      const names = session.getAllTools().map((tool) => tool.name);
      expect(names).toContain('read');
      expect(names).not.toContain('bash');
      expect(names).not.toContain('powershell');
    });
  });

  test("a shell left out of the user's default tools stays inactive", async () => {
    writeFileSync(
      join(root, 'agent', 'settings.json'),
      JSON.stringify({ defaultTools: ['read', 'edit'] }),
    );
    await withPiSession({}, async (session) => {
      expect(session.getActiveToolNames()).toEqual(['read', 'edit']);
    });
  });

  test('a command still waits for the approval its mode asks for', async () => {
    await withPiSession({ originalPermissionMode: 'confirmEdit' }, async (session, proc) => {
      const messages: CLIMessage[] = [];
      proc.on('message', (message) => messages.push(message));
      const runner = session.extensionRunner;
      const verdict = runner.emitToolCall({
        type: 'tool_call',
        toolCallId: 'call-1',
        toolName: 'bash',
        input: { command: 'echo hi' },
      });
      await Bun.sleep(10);
      expect(JSON.stringify(messages)).toContain('echo hi');
      await proc.kill();
      expect(await verdict).toMatchObject({ block: true });
    });
  });
});

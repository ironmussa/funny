/**
 * CodexProcess over `codex app-server`. The end-to-end tests run a fake app
 * server (a script played through this test's own runtime, so they run on
 * every platform) that follows a per-test script and records what funny sent;
 * the item tests feed notifications straight to the process.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { parseCodexCommand } from '@funny/shared/codex-commands';

import {
  codexConfigOverrides,
  normalizeEffort,
  resolveCodexSandboxOptions,
} from '../agents/codex-config.js';
import { CodexProcess } from '../agents/codex-process.js';
import { gitMetadataDirectories } from '../agents/git-metadata.js';
import type { ClaudeProcessOptions, CLIMessage } from '../agents/types.js';

const options = {
  prompt: 'hello',
  cwd: process.cwd(),
  model: 'gpt-6-astra',
};

// ── Fake app server ─────────────────────────────────────────────────

const FAKE_SERVER = `
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const log = (entry) => appendFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify(entry) + '\\n');
log({ argv: process.argv.slice(2) });
const script = JSON.parse(process.env.FAKE_CODEX_SCRIPT || '{}');
const turns = script.turns || [];
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
const waiting = new Map();
let turnIndex = 0;
let nextServerId = 1000;
let current = null;
const complete = (threadId, turnId, status, error) =>
  send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status, error: error ? { message: error } : null } } });
async function play(turn, threadId, turnId) {
  for (const step of turn.steps || []) {
    if (step.notify) send({ method: step.notify.method, params: { threadId, turnId, ...step.notify.params } });
    if (step.request) {
      const id = nextServerId++;
      const reply = new Promise((resolve) => waiting.set(id, resolve));
      send({ id, method: step.request.method, params: { threadId, turnId, ...step.request.params } });
      log({ reply: await reply });
    }
    if (step.exit !== undefined) process.exit(step.exit);
  }
  if (turn.hang) return;
  complete(threadId, turnId, turn.status || 'completed', turn.error);
}
createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.id !== undefined && !msg.method) {
    waiting.get(msg.id)?.(msg.result ?? { error: msg.error });
    return;
  }
  log({ method: msg.method, params: msg.params });
  if (msg.method === 'initialize') return send({ id: msg.id, result: {} });
  if (msg.method === 'initialized') return;
  if (msg.method === 'thread/start' || msg.method === 'thread/resume') {
    const reply = () => send({ id: msg.id, result: { thread: { id: msg.params.threadId || 'thread-1' } } });
    setTimeout(reply, script.startDelayMs || 0);
    return;
  }
  if (msg.method === 'turn/start') {
    const turnId = 'turn-' + (turnIndex + 1);
    const turn = turns[turnIndex++] || {};
    current = { threadId: msg.params.threadId, turnId };
    send({ id: msg.id, result: { turn: { id: turnId } } });
    setTimeout(() => play(turn, msg.params.threadId, turnId), 5);
    return;
  }
  if (msg.method === 'turn/interrupt') {
    send({ id: msg.id, result: {} });
    if (current) complete(current.threadId, current.turnId, 'interrupted');
    return;
  }
  send({ id: msg.id, result: {} });
});
`;

let fixtureDir: string;
let serverScript: string;

beforeAll(async () => {
  fixtureDir = await mkdtemp(join(tmpdir(), 'funny-codex-app-server-'));
  serverScript = join(fixtureDir, 'fake-app-server.mjs');
  await writeFile(serverScript, FAKE_SERVER);
});

afterAll(async () => {
  // Windows keeps the script busy until the last fake server has exited.
  await rm(fixtureDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(
    () => {},
  );
});

/** A turn of the fake server: steps it plays, then how it ends. */
interface FakeTurn {
  steps?: Array<
    | { notify: { method: string; params: Record<string, unknown> } }
    | { request: { method: string; params: Record<string, unknown> } }
    | { exit: number }
  >;
  status?: 'completed' | 'failed' | 'interrupted';
  error?: string;
  /** Never completes on its own (until `turn/interrupt`). */
  hang?: boolean;
}

/** A CodexProcess that runs the fake server through this test's runtime. */
class FakeCodexProcess extends CodexProcess {
  protected serverExecutable() {
    return { path: process.execPath, args: [serverScript] };
  }
}

type LogEntry = { argv?: string[]; method?: string; params?: any; reply?: any };

interface Run {
  agent: FakeCodexProcess;
  messages: CLIMessage[];
  /** What the fake server recorded: its argv, funny's requests, funny's replies. */
  log: () => Promise<LogEntry[]>;
  /** Resolves with the next `count` results. */
  results: (count?: number) => Promise<Extract<CLIMessage, { type: 'result' }>[]>;
}

let runs = 0;

function startFake(
  turns: FakeTurn[],
  extra: Partial<ClaudeProcessOptions> = {},
  onMessage?: (message: CLIMessage, agent: FakeCodexProcess) => void,
  server: { startDelayMs?: number } = {},
): Run {
  const logFile = join(fixtureDir, `log-${++runs}.jsonl`);
  const agent = new FakeCodexProcess({
    ...options,
    ...extra,
    env: {
      ...extra.env,
      FAKE_CODEX_LOG: logFile,
      FAKE_CODEX_SCRIPT: JSON.stringify({ turns, ...server }),
    },
  });
  const messages: CLIMessage[] = [];
  const results: Extract<CLIMessage, { type: 'result' }>[] = [];
  const waiters: Array<{ count: number; resolve: () => void }> = [];
  agent.on('message', (message: CLIMessage) => {
    messages.push(message);
    if (message.type === 'result') {
      results.push(message);
      for (const waiter of waiters.splice(0)) {
        if (results.length >= waiter.count) waiter.resolve();
        else waiters.push(waiter);
      }
    }
    onMessage?.(message, agent);
  });
  agent.start();
  return {
    agent,
    messages,
    log: async () =>
      (await readFile(logFile, 'utf8'))
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    results: (count = 1) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Codex fake server timed out')), 10_000);
        const done = () => {
          clearTimeout(timer);
          resolve(results.slice(0, count));
        };
        if (results.length >= count) done();
        else waiters.push({ count, resolve: done });
      }),
  };
}

const agentMessage = (id: string, text: string) => ({
  notify: { method: 'item/completed', params: { item: { type: 'agentMessage', id, text } } },
});

function toolUses(messages: CLIMessage[]) {
  return messages.flatMap((message) =>
    message.type === 'assistant'
      ? message.message.content.flatMap((block) => (block.type === 'tool_use' ? [block] : []))
      : [],
  );
}

function toolResults(messages: CLIMessage[]) {
  return messages.flatMap((message) =>
    message.type === 'user'
      ? message.message.content.flatMap((block) => (block.type === 'tool_result' ? [block] : []))
      : [],
  );
}

/** Feed `codex exec`-style events (the SDK's) to the process as app-server notifications. */
function legacyEvents(agent: CodexProcess) {
  const handle = (method: string, params: Record<string, unknown>) =>
    (agent as any).handleNotification({ method, params });
  return async (event: any) => {
    if (event.type !== 'item.completed' && event.type !== 'item.started') return null;
    const item = event.item;
    const appItem =
      item.type === 'file_change'
        ? {
            type: 'fileChange',
            id: item.id,
            status: item.status,
            changes: item.changes.map((c: any) => ({ path: c.path, kind: { type: c.kind } })),
          }
        : { type: 'agentMessage', id: item.id, text: item.text };
    await handle(event.type === 'item.completed' ? 'item/completed' : 'item/started', {
      item: appItem,
    });
    return null;
  };
}

// ── The app-server session ──────────────────────────────────────────

describe('CodexProcess over codex app-server', () => {
  test('starts the app server with funny settings and runs a turn on one thread', async () => {
    const run = startFake([{ steps: [agentMessage('a1', 'Done.')] }], {
      effort: 'max',
      permissionMode: 'ask',
      originalPermissionMode: 'ask',
    });
    try {
      const [result] = await run.results();
      expect(result).toMatchObject({ subtype: 'success', result: 'Done.', session_id: 'thread-1' });
      const log = await run.log();
      const argv = log[0].argv!;
      expect(argv[0]).toBe('app-server');
      expect(argv).toContain('show_raw_agent_reasoning=true');
      expect(argv).toContain('features.default_mode_request_user_input=true');
      const start = log.find((entry) => entry.method === 'thread/start')!;
      expect(start.params).toMatchObject({
        model: 'gpt-6-astra',
        sandbox: 'workspace-write',
        approvalPolicy: 'on-request',
        config: { model_reasoning_effort: 'max' },
      });
      const turn = log.find((entry) => entry.method === 'turn/start')!;
      expect(turn.params).toMatchObject({
        threadId: 'thread-1',
        input: [{ type: 'text', text: 'hello' }],
      });
      expect(run.messages[0]).toMatchObject({ type: 'system', subtype: 'init' });
    } finally {
      await run.agent.kill();
    }
  });

  test('regression: a fresh thread receives the system prefix as developer instructions', async () => {
    // A fresh Codex start never saw funny's system prefix ([PROJECT SECRETS],
    // [PREVIEWABLE ASSETS], project instructions): only a resume carried it,
    // prepended to the prompt.
    const prefix = '[PROJECT SECRETS]\n- STRIPE_KEY\n[/PROJECT SECRETS]';
    const run = startFake([{}], { systemPrefix: prefix });
    try {
      await run.results();
      const log = await run.log();
      const start = log.find((entry) => entry.method === 'thread/start')!;
      expect(start.params.developerInstructions).toBe(prefix);
    } finally {
      await run.agent.kill();
    }
  });

  test('sends no developer instructions without a system prefix', async () => {
    const run = startFake([{}]);
    try {
      await run.results();
      const log = await run.log();
      const start = log.find((entry) => entry.method === 'thread/start')!;
      expect(start.params).not.toHaveProperty('developerInstructions');
    } finally {
      await run.agent.kill();
    }
  });

  test.each([
    { name: 'a new thread', method: 'thread/start', sessionId: undefined },
    { name: 'a resumed thread', method: 'thread/resume', sessionId: 'thread-9' },
  ])(
    'regression: $name sends its approvals to funny, not to the automatic reviewer of Codex',
    async ({ method, sessionId }) => {
      const run = startFake([{}], { sessionId, originalPermissionMode: 'confirmEdit' });
      try {
        await run.results(1);
        const log = await run.log();
        const start = log.find((entry) => entry.method === method)!;
        expect(start.params.approvalPolicy).toBe('on-request');
        expect(start.params.approvalsReviewer).toBe('user');
      } finally {
        await run.agent.kill();
      }
    },
  );

  test('resumes the saved Codex thread', async () => {
    const run = startFake([{}], { sessionId: 'saved-thread' });
    try {
      const [result] = await run.results();
      expect(result.session_id).toBe('saved-thread');
      const log = await run.log();
      expect(log.find((entry) => entry.method === 'thread/resume')?.params).toMatchObject({
        threadId: 'saved-thread',
      });
    } finally {
      await run.agent.kill();
    }
  });

  test.each([
    {
      name: 'failed turn',
      turn: { status: 'failed', error: 'Connection lost' },
      error: 'Connection lost',
    },
    { name: 'completed turn', turn: {}, error: undefined },
  ] as const)('reports a $name through the runtime result contract', async ({ turn, error }) => {
    const run = startFake([{ steps: [agentMessage('a1', 'Partial answer')], ...turn }]);
    try {
      const [result] = await run.results();
      expect(result).toMatchObject({
        subtype: error ? 'error_during_execution' : 'success',
        is_error: !!error,
        result: 'Partial answer',
      });
      expect(result.errors).toEqual(error ? [error] : undefined);
      const errorCards = toolUses(run.messages).filter((block) => block.name === 'ProviderError');
      expect(errorCards).toHaveLength(error ? 1 : 0);
    } finally {
      await run.agent.kill();
    }
  });

  test('a server that exits mid-turn fails the turn instead of hanging', async () => {
    const run = startFake([{ steps: [{ exit: 3 }] }]);
    try {
      const [result] = await run.results();
      expect(result.subtype).toBe('error_during_execution');
      expect(result.errors?.[0]).toContain('exited');
    } finally {
      await run.agent.kill();
    }
  });

  test('a follow-up sent while the thread is still starting runs after the first prompt', async () => {
    // Regression: a follow-up that arrived before thread/start answered ran
    // a turn on no thread ("Codex thread not initialized").
    const run = startFake(
      [{ steps: [agentMessage('a1', 'First.')] }, { steps: [agentMessage('a2', 'Second.')] }],
      {},
      undefined,
      { startDelayMs: 300 },
    );
    try {
      await run.agent.sendPrompt('second');
      const [first, second] = await run.results(2);
      expect(first).toMatchObject({ subtype: 'success', result: 'First.' });
      expect(second).toMatchObject({ subtype: 'success', result: 'Second.' });
      const inputs = (await run.log())
        .filter((entry) => entry.method === 'turn/start')
        .map((entry) => entry.params.input[0].text);
      expect(inputs).toEqual(['hello', 'second']);
    } finally {
      await run.agent.kill();
    }
  });

  test('a steer interrupts the turn in flight and runs the new prompt on the same thread', async () => {
    const run = startFake([{ hang: true }, { steps: [agentMessage('a1', 'OK')] }]);
    try {
      await new Promise((resolve) => setTimeout(resolve, 300));
      await run.agent.steerPrompt('Reply OK instead.');
      const [first, second] = await run.results(2);
      expect(first).toMatchObject({
        subtype: 'error_during_execution',
        errors: ['Turn cancelled'],
      });
      expect(second).toMatchObject({ subtype: 'success', result: 'OK' });
      const log = await run.log();
      expect(log.filter((entry) => entry.method === 'turn/interrupt')).toHaveLength(1);
      expect(log.filter((entry) => entry.method === 'turn/start')).toHaveLength(2);
      expect(log.filter((entry) => entry.method === 'thread/start')).toHaveLength(1);
    } finally {
      await run.agent.kill();
    }
  });
});

// ── Questions ───────────────────────────────────────────────────────

describe('Codex questions', () => {
  const question = {
    request: {
      method: 'item/tool/requestUserInput',
      params: {
        itemId: 'q1',
        isBlocking: true,
        questions: [
          {
            id: 'indent',
            header: 'Indentation',
            question: 'Tabs or spaces?',
            isOther: false,
            isSecret: false,
            options: [
              { label: 'Tabs', description: 'Tab characters.' },
              { label: 'Spaces', description: 'Space characters.' },
            ],
          },
        ],
      },
    },
  };

  test('shows the question card and answers Codex with the card answer, in the same turn', async () => {
    const run = startFake(
      [{ steps: [question, agentMessage('a1', 'You chose Spaces.')] }],
      {},
      (message, agent) => {
        if (message.type !== 'assistant') return;
        const ask = message.message.content.find(
          (block) => block.type === 'tool_use' && block.name === 'AskUserQuestion',
        );
        if (ask) {
          void agent.sendPrompt('[Indentation] Tabs or spaces?\n→ Spaces — Space characters.');
        }
      },
    );
    try {
      const [result] = await run.results();
      expect(result).toMatchObject({ subtype: 'success', result: 'You chose Spaces.' });
      const [ask] = toolUses(run.messages).filter((block) => block.name === 'AskUserQuestion');
      expect(ask.input).toEqual({
        questions: [
          {
            header: 'Indentation',
            question: 'Tabs or spaces?',
            multiSelect: false,
            options: [
              { label: 'Tabs', description: 'Tab characters.' },
              { label: 'Spaces', description: 'Space characters.' },
            ],
          },
        ],
      });
      // The answer closes the card it belongs to.
      expect(toolResults(run.messages).find((r) => r.tool_use_id === ask.id)?.content).toContain(
        'Spaces',
      );
      const log = await run.log();
      expect(log.find((entry) => entry.reply)?.reply).toEqual({
        answers: { indent: { answers: ['Spaces'] } },
      });
      // The answer did not start a turn of its own.
      expect(log.filter((entry) => entry.method === 'turn/start')).toHaveLength(1);
    } finally {
      await run.agent.kill();
    }
  });

  test('an agent denied AskUserQuestion, or a read-only one, is not offered the question tool', () => {
    const feature = 'features.default_mode_request_user_input=true';
    expect(codexConfigOverrides({}, {})).toContain(feature);
    expect(codexConfigOverrides({ disallowedTools: ['AskUserQuestion'] }, {})).not.toContain(
      feature,
    );
    expect(codexConfigOverrides({ readOnly: true }, {})).not.toContain(feature);
  });
});

// ── Approvals ───────────────────────────────────────────────────────

describe('Codex approvals', () => {
  const commandApproval = {
    request: {
      method: 'item/commandExecution/requestApproval',
      params: { itemId: 'cmd1', command: 'git push origin HEAD', reason: 'needs network' },
    },
  };

  test('a live approval card is answered on the same process', async () => {
    const run = startFake([{ steps: [commandApproval] }], {}, (message, agent) => {
      if (message.type !== 'permission_request') return;
      expect(agent.getPendingPermission(message.requestId)).toEqual({
        toolName: 'Bash',
        toolInput: 'git push origin HEAD',
      });
      void agent.respondToPermission(message.requestId, 'allow_once');
    });
    try {
      await run.results();
      const request = run.messages.find((message) => message.type === 'permission_request');
      expect(request).toMatchObject({
        toolName: 'Bash',
        toolInput: 'git push origin HEAD',
        canAlwaysAllow: true,
        canDeny: true,
        transport: 'codex-acp',
      });
      const log = await run.log();
      expect(log.find((entry) => entry.reply)?.reply).toEqual({ decision: 'accept' });
      // Answered once: the request is no longer pending.
      if (request?.type !== 'permission_request') throw new Error('no request');
      expect(await run.agent.respondToPermission(request.requestId, 'deny')).toBe(false);
    } finally {
      await run.agent.kill();
    }
  });

  test.each([
    { decision: 'allow', reply: 'accept' },
    { decision: 'deny', reply: 'decline' },
  ] as const)('a saved $decision rule answers without a card', async ({ decision, reply }) => {
    const run = startFake([{ steps: [commandApproval] }], {
      permissionRuleLookup: async ({ toolName, toolInput }) =>
        toolName === 'Bash' && toolInput === 'git push origin HEAD' ? { decision } : null,
    });
    try {
      await run.results();
      expect(run.messages.some((message) => message.type === 'permission_request')).toBe(false);
      const log = await run.log();
      expect(log.find((entry) => entry.reply)?.reply).toEqual({ decision: reply });
    } finally {
      await run.agent.kill();
    }
  });

  test('a follow-up while an approval waits declines it and runs next', async () => {
    const run = startFake(
      [{ steps: [commandApproval] }, { steps: [agentMessage('a1', 'Next.')] }],
      {},
      (message, agent) => {
        if (message.type === 'permission_request') void agent.sendPrompt('Do something else.');
      },
    );
    try {
      const [, second] = await run.results(2);
      expect(second).toMatchObject({ subtype: 'success', result: 'Next.' });
      const log = await run.log();
      expect(log.find((entry) => entry.reply)?.reply).toEqual({ decision: 'decline' });
    } finally {
      await run.agent.kill();
    }
  });

  test('a file-change approval names the files Codex started changing', async () => {
    const run = startFake(
      [
        {
          steps: [
            {
              notify: {
                method: 'item/started',
                params: {
                  item: {
                    type: 'fileChange',
                    id: 'fc1',
                    status: 'inProgress',
                    changes: [
                      { path: 'src/a.ts', kind: { type: 'update', move_path: null }, diff: '' },
                    ],
                  },
                },
              },
            },
            {
              request: {
                method: 'item/fileChange/requestApproval',
                params: { itemId: 'fc1', reason: 'outside the workspace' },
              },
            },
          ],
        },
      ],
      {},
      (message, agent) => {
        if (message.type === 'permission_request')
          void agent.respondToPermission(message.requestId, 'deny');
      },
    );
    try {
      await run.results();
      const request = run.messages.find((message) => message.type === 'permission_request');
      expect(request).toMatchObject({ toolName: 'Edit' });
      if (request?.type !== 'permission_request') throw new Error('no request');
      expect(JSON.parse(request.toolInput!)).toEqual({
        file_path: 'src/a.ts',
        description: 'outside the workspace',
      });
      const log = await run.log();
      expect(log.find((entry) => entry.reply)?.reply).toEqual({ decision: 'decline' });
    } finally {
      await run.agent.kill();
    }
  });
});

// ── Commands ────────────────────────────────────────────────────────

describe('Codex commands', () => {
  test('parses commands with arguments without treating file paths as commands', () => {
    expect(parseCodexCommand(' /review --base develop ')).toEqual({
      name: 'review',
      args: '--base develop',
    });
    expect(parseCodexCommand('/tmp/file.ts')).toBeNull();
    expect(parseCodexCommand('Explain /review')).toBeNull();
  });

  test.each([
    ['/typo', 'Unknown Codex command /typo'],
    ['/logout', '/logout is not supported in Funny'],
    ['/compact', 'Send a message before compacting'],
    ['/status extra', '/status does not accept arguments'],
  ])('handles %s locally without invoking the model', async (prompt, error) => {
    const run = startFake([], { prompt });
    try {
      const [result] = await run.results();
      expect(result).toMatchObject({
        subtype: 'error_during_execution',
        errors: [expect.stringContaining(error)],
      });
      expect((await run.log()).some((entry) => entry.method === 'turn/start')).toBe(false);
    } finally {
      await run.agent.kill();
    }
  });
});

// ── Read-only agents ────────────────────────────────────────────────

// A read-only Codex agent: Codex's `read-only` sandbox reads every file, so a
// permission profile hides the credentials and funny's data, and the thread
// must not ask for a sandbox too (Codex then ignores the profile).
describe('a read-only Codex agent', () => {
  test('runs in a permission profile that hides the credentials, without a sandbox', async () => {
    const run = startFake([{}], {
      readOnly: true,
      permissionMode: 'plan',
      originalPermissionMode: 'plan',
      readOnlyHiddenPaths: ['/srv/funny-data'],
    });
    try {
      await run.results();
      const log = await run.log();
      const argv = log[0].argv!;
      expect(argv).toContain('default_permissions="funny_read_only"');
      expect(argv).toContain('permissions.funny_read_only.extends=":read-only"');
      const filesystem = argv.find((arg) =>
        arg.startsWith('permissions.funny_read_only.filesystem='),
      );
      expect(filesystem).toContain('"/srv/funny-data" = "none"');
      // Paths in the platform's separators (the TOML string escapes a backslash).
      expect(filesystem).toMatch(/[\\/]\.funny" = "none"/);
      expect(filesystem).toMatch(/[\\/]\.config[\\/]+gh" = "none"/);
      expect(argv.find((arg) => arg.startsWith('shell_environment_policy.exclude='))).toContain(
        '"GH_TOKEN"',
      );
      const start = log.find((entry) => entry.method === 'thread/start')!;
      expect(start.params.sandbox).toBeUndefined();
      expect(start.params.approvalPolicy).toBeUndefined();
    } finally {
      await run.agent.kill();
    }
  });

  test('another agent keeps its sandbox and no profile', async () => {
    const run = startFake([{}], { permissionMode: 'plan', originalPermissionMode: 'plan' });
    try {
      await run.results();
      const log = await run.log();
      expect(log[0].argv!.some((arg) => arg.startsWith('default_permissions='))).toBe(false);
      expect(log.find((entry) => entry.method === 'thread/start')!.params.sandbox).toBe(
        'read-only',
      );
    } finally {
      await run.agent.kill();
    }
  });

  test('refuses slash commands, which start a thread outside the profile', async () => {
    const run = startFake([], { prompt: '/review', readOnly: true });
    try {
      const [result] = await run.results();
      expect(result.errors?.[0]).toContain('may only read');
    } finally {
      await run.agent.kill();
    }
  });
});

// ── Items into cards ────────────────────────────────────────────────

describe('Codex items', () => {
  function attach() {
    const agent = new CodexProcess(options);
    (agent as any).threadId = 'thread-1';
    const messages: any[] = [];
    agent.on('message', (message) => messages.push(message));
    const notify = (method: string, params: Record<string, unknown>) =>
      (agent as any).handleNotification({ method, params }) as Promise<void>;
    return { agent, messages, notify };
  }

  test.each(['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const)(
    'forwards supported reasoning effort %s without downgrading it',
    (effort) => {
      expect(normalizeEffort(effort)).toBe(effort);
    },
  );

  test('preserves the existing fallback for unknown reasoning efforts', () => {
    expect(normalizeEffort(undefined)).toBeUndefined();
    expect(normalizeEffort('unsupported')).toBe('high');
  });

  test('maps Funny permission modes to the intended Codex sandbox', () => {
    expect(resolveCodexSandboxOptions('plan')).toEqual({
      sandboxMode: 'read-only',
      approvalPolicy: 'never',
    });
    expect(resolveCodexSandboxOptions('autoEdit')).toEqual({
      sandboxMode: 'danger-full-access',
      approvalPolicy: 'never',
    });
    expect(resolveCodexSandboxOptions('confirmEdit', true)).toEqual({
      sandboxMode: 'workspace-write',
      approvalPolicy: 'on-request',
      networkAccessEnabled: true,
    });
  });

  test('publishes the context window from the latest request, never the thread total', async () => {
    const { messages, notify } = attach();
    await notify('thread/tokenUsage/updated', {
      threadId: 'thread-1',
      tokenUsage: {
        total: { inputTokens: 900_000, cachedInputTokens: 800_000, outputTokens: 9_000 },
        last: { inputTokens: 20_000, cachedInputTokens: 16_000, outputTokens: 100 },
        modelContextWindow: 258_400,
      },
    });
    const usage = messages.find((m) => m.type === 'assistant' && m.message.usage)?.message.usage;
    expect(usage).toEqual({
      input_tokens: 4_000,
      cache_read_input_tokens: 16_000,
      cache_creation_input_tokens: 0,
      output_tokens: 100,
      max_tokens: 258_400,
    });
  });

  test('streams agent text under one stable message ID, at most every 100 ms', async () => {
    const { agent, messages, notify } = attach();
    await (agent as any).beginTurn();
    for (const delta of ['Fi', 'nal', ' answer']) {
      await notify('item/agentMessage/delta', { threadId: 'thread-1', itemId: 'answer-1', delta });
    }
    // Only the first delta published; the rest wait for the trailing publish.
    let texts = messages
      .filter((m) => m.type === 'assistant')
      .map((m) => m.message.content[0].text);
    expect(texts).toEqual(['Fi']);
    await new Promise((resolve) => setTimeout(resolve, 150));
    await (agent as any).eventChain;
    texts = messages.filter((m) => m.type === 'assistant').map((m) => m.message.content[0].text);
    expect(texts).toEqual(['Fi', 'Final answer']);
    // The completed item repeats the final text: not published again.
    await notify('item/completed', {
      threadId: 'thread-1',
      item: { type: 'agentMessage', id: 'answer-1', text: 'Final answer' },
    });
    const assistant = messages.filter((m) => m.type === 'assistant');
    expect(assistant).toHaveLength(2);
    expect(new Set(assistant.map((m) => m.message.id)).size).toBe(1);
    expect(assistant[0].message.id).toMatch(/:answer-1$/);
    expect(assistant.every((m) => m.hasStableMessageId === true)).toBe(true);
  });

  test('gives distinct message IDs to reused item IDs across turns', async () => {
    const { agent, messages, notify } = attach();
    const item = (text: string) => ({ type: 'agentMessage', id: 'item_0', text });
    await (agent as any).beginTurn();
    await notify('item/completed', { threadId: 'thread-1', item: item('hola de vuelta') });
    await (agent as any).beginTurn();
    await notify('item/completed', { threadId: 'thread-1', item: item('7') });
    const ids = messages.flatMap((m) => (m.type === 'assistant' ? [m.message.id] : []));
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
    expect(ids[0]).toMatch(/:item_0$/);
    expect(ids[1]).toMatch(/:item_0$/);
  });

  test('turns a plan update into the TodoWrite checklist', async () => {
    const { messages, notify } = attach();
    await notify('turn/plan/updated', {
      threadId: 'thread-1',
      plan: [
        { step: 'Inspect the thread card', status: 'completed' },
        { step: 'Render the checklist', status: 'inProgress' },
        { step: 'Ship it', status: 'pending' },
      ],
    });
    const [todo] = toolUses(messages);
    expect(todo).toMatchObject({
      name: 'TodoWrite',
      input: {
        todos: [
          { content: 'Inspect the thread card', status: 'completed' },
          { content: 'Render the checklist', status: 'in_progress' },
          { content: 'Ship it', status: 'pending' },
        ],
      },
    });
  });

  test('maps commands, declined commands, MCP calls and searches to their cards', async () => {
    const { messages, notify } = attach();
    const done = (item: Record<string, unknown>) =>
      notify('item/completed', { threadId: 'thread-1', item });
    await done({
      type: 'commandExecution',
      id: 'c1',
      command: 'ls',
      status: 'completed',
      aggregatedOutput: 'a.ts',
      exitCode: 0,
    });
    await done({
      type: 'commandExecution',
      id: 'c2',
      command: 'rm -rf /',
      status: 'declined',
      aggregatedOutput: null,
    });
    await done({
      type: 'mcpToolCall',
      id: 'm1',
      server: 'funny',
      tool: 'funny_run_checks',
      status: 'completed',
      arguments: { kind: 'test' },
      result: { content: [{ type: 'text', text: 'ok' }] },
    });
    await done({ type: 'webSearch', id: 'w1', query: 'codex app server' });
    await done({ type: 'userMessage', id: 'u1', content: [] });
    expect(toolUses(messages).map((block) => block.name)).toEqual([
      'Bash',
      'Bash',
      'mcp__funny__funny_run_checks',
      'WebSearch',
    ]);
    const results = toolResults(messages);
    expect(results[0]).toMatchObject({ content: 'a.ts' });
    expect(results[1]).toMatchObject({ content: 'Declined: not approved.', is_error: true });
  });

  test('normalizes Codex file changes to the Edit tool card contract', async () => {
    const { messages, notify } = attach();
    await notify('item/completed', {
      threadId: 'thread-1',
      item: {
        type: 'fileChange',
        id: 'file-change-1',
        status: 'completed',
        changes: [
          {
            path: '/repo/src/config.ts',
            kind: { type: 'update', move_path: null },
            diff: '@@ -1 +1 @@\n-a\n+b',
          },
        ],
      },
    });
    const [edit] = toolUses(messages);
    expect(edit).toMatchObject({
      name: 'Edit',
      input: { changes: { '/repo/src/config.ts': { type: 'update' } } },
    });
    // No Git patch for a path outside any repository: Codex's own diff is kept.
    expect((edit.input as any).changes['/repo/src/config.ts'].unified_diff).toContain('+b');
  });

  test("ignores another thread's notifications", async () => {
    const { messages, agent } = attach();
    (agent as any).onNotification({
      method: 'item/completed',
      params: { threadId: 'other', item: { type: 'agentMessage', id: 'x', text: 'not mine' } },
    });
    await (agent as any).eventChain;
    expect(messages).toEqual([]);
  });

  test('allows linked-worktree Git metadata in workspace-write mode', async () => {
    const root = await mkdtemp(join(tmpdir(), 'funny-codex-worktree-'));
    const repository = join(root, 'repository');
    const worktree = join(root, 'worktree');

    try {
      await mkdir(repository);
      git(repository, ['init']);
      git(repository, ['config', 'user.name', 'Funny test']);
      git(repository, ['config', 'user.email', 'test@example.invalid']);
      await writeFile(join(repository, 'README.md'), 'initial\n');
      git(repository, ['add', 'README.md']);
      git(repository, ['commit', '-m', 'initial']);
      git(repository, ['worktree', 'add', '-b', 'codex-sandbox-test', worktree]);

      const expected = [
        gitOutput(worktree, ['rev-parse', '--path-format=absolute', '--git-dir']),
        gitOutput(worktree, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
      ];

      await expect(gitMetadataDirectories(worktree)).resolves.toEqual(expected);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('captures a patch for a created file outside a Git worktree', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'funny-codex-external-file-'));
    try {
      const filePath = join(cwd, 'askpass');
      await writeFile(filePath, '#!/bin/sh\nprintf \'%s\\n\' "example credential"\n');

      const process = new CodexProcess({ ...options, cwd });
      const messages: any[] = [];
      process.on('message', (message) => messages.push(message));
      // SAFETY: the event carries the legacy 'create' change kind, outside the SDK's
      // PatchChangeKind; isFileCreation in codex-process.ts accepts it.
      const handleEvent = legacyEvents(process);
      await handleEvent({
        type: 'item.completed',
        item: {
          id: 'external-file-change',
          type: 'file_change',
          status: 'completed',
          changes: [{ path: filePath, kind: 'create' }],
        },
      });

      const toolUseMessage = messages.find(
        (message) =>
          message.type === 'assistant' && message.message.content[0]?.type === 'tool_use',
      );
      if (toolUseMessage?.type !== 'assistant') throw new Error('Edit tool call was not emitted');
      expect(toolUseMessage.message.content[0]).toMatchObject({
        type: 'tool_use',
        name: 'Edit',
        input: {
          changes: {
            [filePath]: {
              type: 'create',
              unified_diff: expect.stringContaining('+printf'),
            },
          },
        },
      });
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  test('preserves the content of a deleted temporary file after its creation event', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'funny-codex-temporary-file-'));
    try {
      const filePath = join(cwd, 'askpass');
      await writeFile(filePath, '#!/bin/sh\nprintf \'%s\\n\' "example credential"\n');

      const process = new CodexProcess({ ...options, cwd });
      const messages: any[] = [];
      process.on('message', (message) => messages.push(message));
      // SAFETY: the event carries the legacy 'create' change kind, outside the SDK's
      // PatchChangeKind; isFileCreation in codex-process.ts accepts it.
      const handleEvent = legacyEvents(process);
      await handleEvent({
        type: 'item.completed',
        item: {
          id: 'temporary-file-create',
          type: 'file_change',
          status: 'completed',
          changes: [{ path: filePath, kind: 'create' }],
        },
      });

      await rm(filePath);
      await handleEvent({
        type: 'item.completed',
        item: {
          id: 'temporary-file-delete',
          type: 'file_change',
          status: 'completed',
          changes: [{ path: filePath, kind: 'delete' }],
        },
      });

      const editToolUses = messages.filter(
        (message) =>
          message.type === 'assistant' && message.message.content[0]?.type === 'tool_use',
      );
      expect(editToolUses).toHaveLength(2);
      expect(editToolUses[1].message.content[0]).toMatchObject({
        type: 'tool_use',
        name: 'Edit',
        input: {
          changes: {
            [filePath]: {
              type: 'delete',
              unified_diff: expect.stringContaining(`-printf '%s\\n' "example credential"`),
            },
          },
        },
      });
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  test('captures a file-change patch before emitting the Edit card', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'funny-codex-file-change-'));
    try {
      git(cwd, ['init']);
      git(cwd, ['config', 'user.name', 'Funny test']);
      git(cwd, ['config', 'user.email', 'test@example.invalid']);
      const filePath = join(cwd, 'src', 'config.ts');
      await mkdir(join(cwd, 'src'));
      await writeFile(filePath, 'export const port = 3000;\n');
      git(cwd, ['add', '.']);
      git(cwd, ['commit', '-m', 'initial']);
      await writeFile(filePath, 'export const port = 5173;\n');

      const process = new CodexProcess({ ...options, cwd });
      const messages: any[] = [];
      process.on('message', (message) => messages.push(message));
      const handleEvent = legacyEvents(process);
      await handleEvent({
        type: 'item.completed',
        item: {
          id: 'file-change-with-diff',
          type: 'file_change',
          status: 'completed',
          changes: [{ path: filePath, kind: 'update' }],
        },
      });

      const toolUseMessage = messages.find(
        (message) =>
          message.type === 'assistant' && message.message.content[0]?.type === 'tool_use',
      );
      if (toolUseMessage?.type !== 'assistant') throw new Error('Edit tool call was not emitted');
      expect(toolUseMessage.message.content[0]).toMatchObject({
        type: 'tool_use',
        name: 'Edit',
        input: {
          changes: {
            [filePath]: {
              type: 'update',
              // git writes repository paths with forward slashes on every platform.
              unified_diff: expect.stringContaining('diff --git a/src/config.ts'),
            },
          },
        },
      });
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  test('captures a patch when Codex edits from a sibling worktree', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'funny-codex-agent-cwd-'));
    const editedRepo = await mkdtemp(join(tmpdir(), 'funny-codex-edited-repo-'));
    try {
      git(editedRepo, ['init']);
      git(editedRepo, ['config', 'user.name', 'Funny test']);
      git(editedRepo, ['config', 'user.email', 'test@example.invalid']);
      const filePath = join(editedRepo, 'config.ts');
      await writeFile(filePath, 'export const port = 3000;\n');
      git(editedRepo, ['add', '.']);
      git(editedRepo, ['commit', '-m', 'initial']);
      await writeFile(filePath, 'export const port = 5173;\n');

      const process = new CodexProcess({ ...options, cwd });
      const messages: any[] = [];
      process.on('message', (message) => messages.push(message));
      const handleEvent = legacyEvents(process);
      await handleEvent({
        type: 'item.completed',
        item: {
          id: 'file-change-sibling-worktree',
          type: 'file_change',
          status: 'completed',
          changes: [{ path: filePath, kind: 'update' }],
        },
      });

      const toolUseMessage = messages.find(
        (message) =>
          message.type === 'assistant' && message.message.content[0]?.type === 'tool_use',
      );
      if (toolUseMessage?.type !== 'assistant') throw new Error('Edit tool call was not emitted');
      expect(toolUseMessage.message.content[0]).toMatchObject({
        type: 'tool_use',
        name: 'Edit',
        input: {
          changes: {
            [filePath]: {
              type: 'update',
              unified_diff: expect.stringContaining('+export const port = 5173;'),
            },
          },
        },
      });
    } finally {
      await rm(cwd, { recursive: true, force: true });
      await rm(editedRepo, { recursive: true, force: true });
    }
  });

  test('starts a turn without throwing when the working tree is dirty', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'funny-codex-begin-turn-'));
    try {
      git(cwd, ['init']);
      git(cwd, ['config', 'user.name', 'Funny test']);
      git(cwd, ['config', 'user.email', 'test@example.invalid']);
      await writeFile(join(cwd, 'config.ts'), 'export const port = 3000;\n');
      git(cwd, ['add', '.']);
      git(cwd, ['commit', '-m', 'initial']);
      await writeFile(join(cwd, 'config.ts'), 'export const port = 5173;\n');
      await writeFile(join(cwd, 'untracked.ts'), 'export const extra = true;\n');

      const process = new CodexProcess({ ...options, cwd });
      await expect(process['beginTurn']()).resolves.toBeUndefined();
      const snapshots: Map<string, Buffer> = process['fileChanges']['fileSnapshotsByPath'];
      expect([...snapshots.keys()].sort()).toEqual(
        [join(cwd, 'config.ts'), join(cwd, 'untracked.ts')].sort(),
      );
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  test('captures a patch when an edit restores a dirty file back to HEAD', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'funny-codex-restore-head-'));
    try {
      git(cwd, ['init']);
      git(cwd, ['config', 'user.name', 'Funny test']);
      git(cwd, ['config', 'user.email', 'test@example.invalid']);
      const filePath = join(cwd, 'config.ts');
      await writeFile(filePath, 'export const port = 3000;\n');
      git(cwd, ['add', '.']);
      git(cwd, ['commit', '-m', 'initial']);
      // The file is already dirty when the turn starts…
      await writeFile(filePath, 'export const port = 5173;\n');

      const process = new CodexProcess({ ...options, cwd });
      const messages: any[] = [];
      process.on('message', (message) => messages.push(message));
      await process['beginTurn']();

      // …and Codex edits it back to HEAD, so `git diff` alone reports nothing.
      await writeFile(filePath, 'export const port = 3000;\n');
      await legacyEvents(process)({
        type: 'item.completed',
        item: {
          id: 'restore-to-head',
          type: 'file_change',
          status: 'completed',
          changes: [{ path: filePath, kind: 'update' }],
        },
      });

      const toolUseMessage = messages.find(
        (message) =>
          message.type === 'assistant' && message.message.content[0]?.type === 'tool_use',
      );
      if (toolUseMessage?.type !== 'assistant') throw new Error('Edit tool call was not emitted');
      const unifiedDiff = toolUseMessage.message.content[0].input.changes[filePath].unified_diff;
      expect(unifiedDiff).toContain(`diff --git a/${filePath} b/${filePath}`);
      expect(unifiedDiff).toContain('-export const port = 5173;');
      expect(unifiedDiff).toContain('+export const port = 3000;');
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
});

function git(cwd: string, args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

function gitOutput(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

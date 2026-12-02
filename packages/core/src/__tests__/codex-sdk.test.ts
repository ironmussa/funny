import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'child_process';
import { chmod, mkdtemp, mkdir, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { parseCodexCommand } from '@funny/shared/codex-commands';

import {
  CodexSDKProcess,
  normalizeEffort,
  resolveCodexSandboxOptions,
  resolveCodexSandboxWritableDirectories,
} from '../agents/codex-sdk.js';
import type { CLIMessage } from '../agents/types.js';

const options = {
  prompt: 'hello',
  cwd: '/tmp',
  model: 'gpt-6-astra',
};

// The fixtures are shebang scripts spawned as the Codex binary, which Windows cannot run.
const cannotRunScriptFixture = process.platform === 'win32';

describe('CodexSDKProcess', () => {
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
    const agent = new CodexSDKProcess({
      ...options,
      prompt,
      env: { CODEX_BINARY_PATH: '/nonexistent-codex-command-test' },
    });
    const messages: CLIMessage[] = [];
    agent.on('message', (message) => messages.push(message));
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Command timed out')), 5000);
        agent.on('message', (message) => {
          if (message.type !== 'result') return;
          clearTimeout(timeout);
          resolve();
        });
        agent.start();
      });
      expect(messages).toContainEqual(
        expect.objectContaining({
          type: 'result',
          subtype: 'error_during_execution',
          errors: [expect.stringContaining(error)],
        }),
      );
    } finally {
      await agent.kill();
    }
  });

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

  test.skipIf(cannotRunScriptFixture)(
    'treats an SDK approval failure as recovery, never as a live permission request',
    async () => {
      const fixtureDir = await mkdtemp(join(tmpdir(), 'funny-codex-sdk-permission-'));
      const fixtureBinary = join(fixtureDir, 'codex-fixture.mjs');
      const previousBinary = process.env.CODEX_BINARY_PATH;
      const messages: any[] = [];

      try {
        // Exercise the installed @openai/codex-sdk's real exec/JSONL protocol
        // without a network call or a user credential. Its public event union
        // has no permission request/response operation, so a permission-like
        // failure must remain an error the UI can recover from, not a fake
        // actionable approval.
        await writeFile(
          fixtureBinary,
          `#!/usr/bin/env node
if (process.argv[process.argv.indexOf('--model') + 1] !== 'gpt-6-astra') {
  throw new Error('SDK did not forward the GPT-6 Astra model');
}
if (!process.argv.includes('model_reasoning_effort="max"')) {
  throw new Error('SDK did not forward max reasoning effort');
}
process.stdin.resume();
process.stdin.on('end', () => {
  console.log(JSON.stringify({ type: 'thread.started', thread_id: 'sdk-permission-thread' }));
  console.log(JSON.stringify({ type: 'turn.started' }));
  console.log(JSON.stringify({
    type: 'turn.failed',
    error: { message: 'Approval required before this command can run' },
  }));
});
`,
        );
        await chmod(fixtureBinary, 0o755);
        process.env.CODEX_BINARY_PATH = fixtureBinary;

        const agent = new CodexSDKProcess({ ...options, effort: 'max', permissionMode: 'ask' });
        agent.on('message', (message) => messages.push(message));

        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error('Codex SDK fixture timed out')), 5_000);
          agent.on('message', (message) => {
            if (message.type !== 'result') return;
            clearTimeout(timeout);
            resolve();
          });
          agent.start();
        });

        expect(agent.respondToPermission).toBeUndefined();
        expect(messages.some((message) => message.type === 'permission_request')).toBe(false);
        expect(messages).toContainEqual(
          expect.objectContaining({
            type: 'result',
            subtype: 'error_during_execution',
            errors: ['Approval required before this command can run'],
          }),
        );
        expect(messages).toContainEqual(
          expect.objectContaining({
            type: 'assistant',
            message: expect.objectContaining({
              content: [
                expect.objectContaining({
                  type: 'tool_use',
                  name: 'ProviderError',
                  input: { error: 'Approval required before this command can run' },
                }),
              ],
            }),
          }),
        );

        await agent.kill();
      } finally {
        if (previousBinary === undefined) delete process.env.CODEX_BINARY_PATH;
        else process.env.CODEX_BINARY_PATH = previousBinary;
        await rm(fixtureDir, { recursive: true, force: true });
      }
    },
  );

  test.skipIf(cannotRunScriptFixture).each([
    {
      name: 'stream error',
      ending: {
        type: 'error',
        message: 'Your network connection was interrupted. Please try again.',
      },
      error: 'Your network connection was interrupted. Please try again.',
    },
    {
      name: 'failed turn',
      ending: { type: 'turn.failed', error: { message: 'Connection lost' } },
      error: 'Connection lost',
    },
    {
      name: 'stream ending without a terminal event',
      ending: null,
      error: 'Codex connection ended before the turn completed. Please try again.',
    },
    {
      name: 'completed turn',
      ending: {
        type: 'turn.completed',
        usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 5 },
      },
      error: undefined,
    },
  ])('reports $name through the runtime result contract', async ({ ending, error }) => {
    const fixtureDir = await mkdtemp(join(tmpdir(), 'funny-codex-sdk-network-'));
    const fixtureBinary = join(fixtureDir, 'codex-fixture.mjs');
    const agent = new CodexSDKProcess({
      ...options,
      env: { CODEX_BINARY_PATH: fixtureBinary },
    });
    const messages: CLIMessage[] = [];
    agent.on('message', (message) => messages.push(message));
    let timeout: ReturnType<typeof setTimeout> | undefined;

    try {
      const events = [
        { type: 'thread.started', thread_id: 'sdk-network-thread' },
        { type: 'turn.started' },
        {
          type: 'item.completed',
          item: { id: 'answer', type: 'agent_message', text: 'Partial answer' },
        },
        ...(ending ? [ending] : []),
      ];
      await writeFile(
        fixtureBinary,
        `#!/usr/bin/env node
process.stdin.resume();
process.stdin.on('end', () => {
  for (const event of ${JSON.stringify(events)}) console.log(JSON.stringify(event));
});
`,
      );
      await chmod(fixtureBinary, 0o755);
      await new Promise<void>((resolve, reject) => {
        timeout = setTimeout(() => reject(new Error('Codex network fixture timed out')), 5_000);
        agent.on('message', (message) => {
          if (message.type === 'result') resolve();
        });
        agent.start();
      });

      const results = messages.filter((message) => message.type === 'result');
      expect(results).toHaveLength(1);
      const expected: Record<string, unknown> = {
        subtype: error ? 'error_during_execution' : 'success',
        is_error: !!error,
        result: 'Partial answer',
      };
      if (error) expected.errors = [error];
      expect(results[0]).toMatchObject(expected);
      const errorCards = messages.filter(
        (message) =>
          message.type === 'assistant' &&
          message.message.content.some(
            (block) => block.type === 'tool_use' && block.name === 'ProviderError',
          ),
      );
      expect(errorCards).toHaveLength(error ? 1 : 0);
    } finally {
      clearTimeout(timeout);
      await agent.kill();
      await rm(fixtureDir, { recursive: true, force: true });
    }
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

      await expect(resolveCodexSandboxWritableDirectories(worktree)).resolves.toEqual(expected);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('does not publish aggregate turn usage as context-window usage', async () => {
    const process = new CodexSDKProcess(options);
    const messages: any[] = [];
    process.on('message', (message) => messages.push(message));

    const handleEvent = process['handleEvent'].bind(process);
    await handleEvent({
      type: 'turn.completed',
      usage: {
        input_tokens: 186_000,
        cached_input_tokens: 180_000,
        cache_write_input_tokens: 0,
        output_tokens: 500,
        reasoning_output_tokens: 0,
      },
    });

    // Turn usage includes every model request made while Codex works. It is
    // not the current context-window size and must never drive the UI meter.
    expect(messages).toEqual([]);
  });

  test('streams changed agent-message text with one stable message ID', async () => {
    const process = new CodexSDKProcess(options);
    const messages: any[] = [];
    process.on('message', (message) => messages.push(message));

    const handleEvent = process['handleEvent'].bind(process);
    await handleEvent({ type: 'thread.started', thread_id: 'thread-1' });
    await handleEvent({
      type: 'item.started',
      item: { id: 'answer-1', type: 'agent_message', text: '' },
    });
    await handleEvent({
      type: 'item.updated',
      item: { id: 'answer-1', type: 'agent_message', text: 'Draft' },
    });
    await handleEvent({
      type: 'item.updated',
      item: { id: 'answer-1', type: 'agent_message', text: 'Final answer' },
    });
    const result = await handleEvent({
      type: 'item.completed',
      item: { id: 'answer-1', type: 'agent_message', text: 'Final answer' },
    });

    const assistantMessages = messages.filter((message) => message.type === 'assistant');
    // Within a turn the item ID is stable, so both updates carry the same
    // (turn-scoped) message ID — the runtime merges them into one card.
    expect(assistantMessages).toHaveLength(2);
    const ids = assistantMessages.map((m) => m.message.id);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[0]).toMatch(/:answer-1$/);
    expect(assistantMessages.every((m) => m.hasStableMessageId === true)).toBe(true);
    expect(assistantMessages.map((m) => m.message.content[0].text)).toEqual([
      'Draft',
      'Final answer',
    ]);
    expect(result).toBe('Final answer');
  });

  test('gives distinct message IDs to reused item IDs across turns', async () => {
    const process = new CodexSDKProcess(options);
    const messages: any[] = [];
    process.on('message', (message) => messages.push(message));

    const handleEvent = process['handleEvent'].bind(process);
    const beginTurn = process['beginTurn'].bind(process);

    // Turn 1 — Codex numbers its first message item ordinally.
    beginTurn();
    await handleEvent({
      type: 'item.completed',
      item: { id: 'item_0', type: 'agent_message', text: 'hola de vuelta' },
    });

    // Turn 2 — Codex reuses the same ordinal item ID for a different reply.
    beginTurn();
    await handleEvent({
      type: 'item.completed',
      item: { id: 'item_0', type: 'agent_message', text: '7' },
    });

    const ids = messages.flatMap((m) => (m.type === 'assistant' ? [m.message.id] : []));
    expect(ids).toHaveLength(2);
    // Both end in the reused SDK id but differ by turn namespace, so the
    // runtime persists two rows instead of overwriting the first reply.
    expect(ids[0]).not.toBe(ids[1]);
    expect(ids[0]).toMatch(/:item_0$/);
    expect(ids[1]).toMatch(/:item_0$/);
  });

  test('normalizes Codex todo_list items to the TodoWrite checklist contract', async () => {
    const process = new CodexSDKProcess(options);
    const messages: any[] = [];
    process.on('message', (message) => messages.push(message));

    const handleEvent = process['handleEvent'].bind(process);
    await handleEvent({
      type: 'item.completed',
      item: {
        id: 'todos-1',
        type: 'todo_list',
        items: [
          { text: 'Inspect the thread card', completed: true },
          { text: 'Render the checklist', completed: false },
        ],
      },
    });

    const toolUseMessage = messages.find(
      (message) => message.type === 'assistant' && message.message.content[0]?.type === 'tool_use',
    );
    if (toolUseMessage?.type !== 'assistant')
      throw new Error('TodoWrite tool call was not emitted');
    expect(toolUseMessage.message.content[0]).toMatchObject({
      type: 'tool_use',
      name: 'TodoWrite',
      input: {
        todos: [
          { content: 'Inspect the thread card', status: 'completed' },
          { content: 'Render the checklist', status: 'pending' },
        ],
      },
    });
  });

  test('normalizes Codex file changes to the ACP Edit tool card contract', async () => {
    const process = new CodexSDKProcess(options);
    const messages: any[] = [];
    process.on('message', (message) => messages.push(message));

    const handleEvent = process['handleEvent'].bind(process);
    await handleEvent({
      type: 'item.completed',
      item: {
        id: 'file-change-1',
        type: 'file_change',
        status: 'completed',
        changes: [{ path: '/repo/src/config.ts', kind: 'update' }],
      },
    });

    const toolUseMessage = messages.find(
      (message) => message.type === 'assistant' && message.message.content[0]?.type === 'tool_use',
    );
    expect(toolUseMessage).toBeDefined();
    if (toolUseMessage.type !== 'assistant') throw new Error('unreachable');
    const toolUse = toolUseMessage.message.content[0];
    expect(toolUse).toMatchObject({
      type: 'tool_use',
      name: 'Edit',
      input: {
        changes: {
          '/repo/src/config.ts': { type: 'update' },
        },
      },
    });
  });

  test('captures a patch for a created file outside a Git worktree', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'funny-codex-external-file-'));
    try {
      const filePath = join(cwd, 'askpass');
      await writeFile(filePath, '#!/bin/sh\nprintf \'%s\\n\' "example credential"\n');

      const process = new CodexSDKProcess({ ...options, cwd });
      const messages: any[] = [];
      process.on('message', (message) => messages.push(message));
      // SAFETY: the event carries the legacy 'create' change kind, outside the SDK's
      // PatchChangeKind; handleEvent still accepts it (isFileCreation in codex-sdk.ts).
      const handleEvent = (process as any).handleEvent.bind(process);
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

      const process = new CodexSDKProcess({ ...options, cwd });
      const messages: any[] = [];
      process.on('message', (message) => messages.push(message));
      // SAFETY: the event carries the legacy 'create' change kind, outside the SDK's
      // PatchChangeKind; handleEvent still accepts it (isFileCreation in codex-sdk.ts).
      const handleEvent = (process as any).handleEvent.bind(process);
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

      const process = new CodexSDKProcess({ ...options, cwd });
      const messages: any[] = [];
      process.on('message', (message) => messages.push(message));
      const handleEvent = process['handleEvent'].bind(process);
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

      const process = new CodexSDKProcess({ ...options, cwd });
      const messages: any[] = [];
      process.on('message', (message) => messages.push(message));
      const handleEvent = process['handleEvent'].bind(process);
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

      const process = new CodexSDKProcess({ ...options, cwd });
      await expect(process['beginTurn']()).resolves.toBeUndefined();
      const snapshots: Map<string, Buffer> = process['fileSnapshotsByPath'];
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

      const process = new CodexSDKProcess({ ...options, cwd });
      const messages: any[] = [];
      process.on('message', (message) => messages.push(message));
      await process['beginTurn']();

      // …and Codex edits it back to HEAD, so `git diff` alone reports nothing.
      await writeFile(filePath, 'export const port = 3000;\n');
      await process['handleEvent']({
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

// A read-only Codex agent: Codex's `read-only` sandbox reads every file, so a
// permission profile hides the credentials and funny's data, and the thread
// must not pass `--sandbox` too (Codex then ignores the profile).
describe.skipIf(cannotRunScriptFixture)('a read-only Codex agent', () => {
  /** Run the agent against a fixture `codex` that records its arguments. */
  async function argvOf(extra: Record<string, unknown>): Promise<string[]> {
    const dir = await mkdtemp(join(tmpdir(), 'funny-codex-ro-'));
    const binary = join(dir, 'codex-fixture.mjs');
    const argvFile = join(dir, 'argv.json');
    const previous = process.env.CODEX_BINARY_PATH;
    try {
      await writeFile(
        binary,
        `#!/usr/bin/env node
require('fs').writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)));
process.stdin.resume();
process.stdin.on('end', () => {
  console.log(JSON.stringify({ type: 'thread.started', thread_id: 'ro-thread' }));
  console.log(JSON.stringify({ type: 'turn.started' }));
  console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 } }));
});
`.replace("require('fs')", "(await import('fs'))"),
      );
      await chmod(binary, 0o755);
      process.env.CODEX_BINARY_PATH = binary;
      const agent = new CodexSDKProcess({ ...options, ...extra });
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Codex fixture timed out')), 5_000);
        agent.on('message', (message) => {
          if (message.type !== 'result') return;
          clearTimeout(timeout);
          resolve();
        });
        agent.start();
      });
      return JSON.parse(await Bun.file(argvFile).text()) as string[];
    } finally {
      if (previous === undefined) delete process.env.CODEX_BINARY_PATH;
      else process.env.CODEX_BINARY_PATH = previous;
      await rm(dir, { recursive: true, force: true });
    }
  }

  test('runs in a permission profile that hides the credentials, without --sandbox', async () => {
    const argv = await argvOf({
      readOnly: true,
      permissionMode: 'plan',
      originalPermissionMode: 'plan',
      readOnlyHiddenPaths: ['/srv/funny-data'],
    });
    expect(argv).not.toContain('--sandbox');
    expect(argv).toContain('default_permissions="funny_read_only"');
    expect(argv).toContain('permissions.funny_read_only.extends=":read-only"');
    const filesystem = argv.find((arg) =>
      arg.startsWith('permissions.funny_read_only.filesystem='),
    );
    expect(filesystem).toContain('"/srv/funny-data" = "none"');
    expect(filesystem).toContain('/.funny" = "none"');
    expect(filesystem).toContain('/.config/gh" = "none"');
    expect(argv.find((arg) => arg.startsWith('shell_environment_policy.exclude='))).toContain(
      '"GH_TOKEN"',
    );
  });

  test('another agent keeps its sandbox flag and no profile', async () => {
    const argv = await argvOf({ permissionMode: 'plan', originalPermissionMode: 'plan' });
    expect(argv[argv.indexOf('--sandbox') + 1]).toBe('read-only');
    expect(argv.some((arg) => arg.startsWith('default_permissions='))).toBe(false);
  });

  test('refuses slash commands, which start a thread outside the profile', async () => {
    const agent = new CodexSDKProcess({
      ...options,
      prompt: '/review',
      readOnly: true,
      env: { CODEX_BINARY_PATH: '/nonexistent-codex-command-test' },
    });
    const messages: CLIMessage[] = [];
    agent.on('message', (message) => messages.push(message));
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Command timed out')), 5000);
      agent.on('message', (message) => {
        if (message.type !== 'result') return;
        clearTimeout(timeout);
        resolve();
      });
      agent.start();
    });
    expect(messages).toContainEqual(
      expect.objectContaining({
        type: 'result',
        errors: [expect.stringContaining('may only read')],
      }),
    );
  });
});

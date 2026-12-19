/**
 * The Claude CLI offers AskUserQuestion and ExitPlanMode to the model only
 * when its host declares a permission prompt: run non-interactively without
 * one (as under the SDK), it drops both from the tool list, and the question
 * and plan cards never show. Passing `canUseTool` is what declares it (the SDK
 * adds `--permission-prompt-tool=stdio`).
 */
import { describe, expect, mock, test } from 'bun:test';

import type { Options } from '@anthropic-ai/claude-agent-sdk';

import { unattendedPermissionDenial } from '../agents/sdk-claude-helpers.js';

let captured: Options | undefined;

mock.module('@anthropic-ai/claude-agent-sdk', () => ({
  query: ({ options }: { options: Options }) => {
    captured = options;
    // Stop the run here: only the options matter.
    throw new Error('stop after options');
  },
}));

const PERMISSION_DENIED =
  /(?:requested permissions? to (?:use|edit)|is a sensitive file|hasn't been granted|hasn't granted)/i;

describe('the Claude permission prompt', () => {
  test('every query declares canUseTool', async () => {
    const { SDKClaudeProcess } = await import('../agents/sdk-claude.js');
    const proc = new SDKClaudeProcess({ prompt: 'hi', cwd: process.cwd() });
    // Any existing executable: the run stops at the mocked query, before it is spawned.
    const saved = process.env.CLAUDE_BINARY_PATH;
    process.env.CLAUDE_BINARY_PATH = process.execPath;
    await proc['runProcess']().catch(() => {});
    if (saved === undefined) delete process.env.CLAUDE_BINARY_PATH;
    else process.env.CLAUDE_BINARY_PATH = saved;
    expect(typeof captured?.canUseTool).toBe('function');
    expect(captured?.permissionPromptToolName).toBeUndefined();
  });

  test('canUseTool denies with the sentence the runtime turns into an approval card', async () => {
    const answer = await captured!.canUseTool!(
      'Edit',
      { file_path: 'a.ts' },
      {
        signal: new AbortController().signal,
        decisionReason: 'a.ts is a sensitive file.',
        toolUseID: 'tu1',
        requestId: 'req1',
      },
    );
    if (answer?.behavior !== 'deny') throw new Error('canUseTool must deny');
    expect(answer.message).toMatch(PERMISSION_DENIED);
    expect(answer.message).toContain('a.ts is a sensitive file.');
  });

  test('the denial without a reason still reads as a permission request', () => {
    const { message } = unattendedPermissionDenial('Bash');
    expect(message).toBe(
      "Claude requested permissions to use Bash, but you haven't granted it yet.",
    );
    expect(message).toMatch(PERMISSION_DENIED);
  });
});

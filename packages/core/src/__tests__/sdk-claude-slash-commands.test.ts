import { describe, expect, test } from 'bun:test';

import type { SDKCompactBoundaryMessage, SDKSystemMessage } from '@anthropic-ai/claude-agent-sdk';

import { SDKClaudeProcess } from '../agents/sdk-claude.js';
import { sdkMessage, type SdkWireFields } from './helpers/test-helpers.js';

// funny's side of the `/compact` contract (issue #758): the send boundary checks
// a command against the `init` list, and the thread shows a compaction from
// `compact_boundary`. No SDK process is spawned; that the real Claude Code sends
// these messages is what `sdk-compaction.integration.test.ts` checks.
// `satisfies` keeps the inputs on the SDK's own wire field names.

function translate<F extends SdkWireFields>(fields: F) {
  const proc = new SDKClaudeProcess({ prompt: 'hi', cwd: '/tmp' });
  return proc['translateMessage'](sdkMessage(fields));
}

describe('SDKClaudeProcess slash-command messages', () => {
  test('init carries the slash_commands list and the session fields', () => {
    const init = {
      type: 'system',
      subtype: 'init',
      session_id: 'session-init',
      tools: ['Read', 'Bash'],
      model: 'claude-test-model',
      cwd: '/work/repo',
      slash_commands: ['compact', 'context', 'review'],
    } satisfies Partial<SDKSystemMessage>;

    expect(translate(init)).toEqual({
      type: 'system',
      subtype: 'init',
      session_id: 'session-init',
      tools: ['Read', 'Bash'],
      model: 'claude-test-model',
      cwd: '/work/repo',
      slashCommands: ['compact', 'context', 'review'],
    });
  });

  test('compact_boundary carries the trigger, both token counts and the session', () => {
    const boundary = {
      type: 'system',
      subtype: 'compact_boundary',
      session_id: 'session-compact',
      compact_metadata: { trigger: 'manual', pre_tokens: 150_000, post_tokens: 12_000 },
    } satisfies Partial<SDKCompactBoundaryMessage>;

    expect(translate(boundary)).toStrictEqual({
      type: 'compact_boundary',
      trigger: 'manual',
      preTokens: 150_000,
      postTokens: 12_000,
      sessionId: 'session-compact',
    });
  });
});

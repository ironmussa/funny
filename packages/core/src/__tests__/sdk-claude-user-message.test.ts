import { describe, expect, test } from 'bun:test';

import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';

import { toUserMessage } from '../agents/sdk-claude-helpers.js';

// A user message as the SDK sends it; `content` is left loose to cover the plain-text case.
const userMessage = (content: unknown): SDKMessage =>
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- a test fixture of the SDK's wire shape
  ({ type: 'user', message: { role: 'user', content } }) as unknown as SDKMessage;

describe('toUserMessage', () => {
  test('passes plain-text content through instead of failing', () => {
    expect(toUserMessage(userMessage('continue with the plan'))).toEqual({
      type: 'user',
      message: { role: 'user', content: 'continue with the plan' },
    });
  });

  test('flattens a tool result made of text blocks into a string', () => {
    const result = toUserMessage(
      userMessage([
        {
          type: 'tool_result',
          tool_use_id: 't1',
          content: [
            { type: 'text', text: 'a' },
            { type: 'text', text: 'b' },
          ],
        },
      ]),
    );
    expect(result?.message.content).toEqual([
      { type: 'tool_result', tool_use_id: 't1', content: 'a\n\nb' },
    ]);
  });

  test('returns null without content', () => {
    expect(toUserMessage(userMessage(undefined))).toBeNull();
  });
});

import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

const mocks = (() => ({
  tm: {
    getThread: vi.fn(),
    getThreadWithMessages: vi.fn(),
  },
  threadManager: {
    updateThread: vi.fn(),
  },
}))();

mock.module('../../services/thread-manager.js', () => mocks.tm);

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn() },
}));

import {
  autoResumeRecoveryReason,
  INTERRUPTED_BEFORE_SESSION,
  recoverThreadContext,
} from '../../services/agent-startup/recover-context.js';
import { createThreadManagerFake } from '../helpers/builders.js';

describe('autoResumeRecoveryReason', () => {
  test('rebuilds the history of a thread interrupted before its agent saved a session', () => {
    expect(autoResumeRecoveryReason({ sessionId: null, contextRecoveryReason: null })).toBe(
      INTERRUPTED_BEFORE_SESSION,
    );
    expect(autoResumeRecoveryReason({})).toBe(INTERRUPTED_BEFORE_SESSION);
  });

  test('lets a thread with a session resume it', () => {
    expect(autoResumeRecoveryReason({ sessionId: 'sess-1' })).toBeNull();
  });

  test('keeps a recovery reason already set', () => {
    expect(
      autoResumeRecoveryReason({ sessionId: null, contextRecoveryReason: 'forked' }),
    ).toBeNull();
  });
});

describe('recoverThreadContext', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('rebuilds copied history for the first message in a DB-only fork', async () => {
    mocks.tm.getThread.mockResolvedValue({
      id: 'fork-1',
      sessionId: null,
      contextRecoveryReason: 'forked',
      mergedAt: null,
    });
    mocks.tm.getThreadWithMessages.mockResolvedValue({
      messages: [
        { role: 'user', content: 'Implement the login page', images: null, toolCalls: [] },
        { role: 'assistant', content: 'I will implement it.', toolCalls: [] },
      ],
    });

    const result = await recoverThreadContext({
      threadId: 'fork-1',
      prompt: 'Use email magic links instead.',
      thread: {
        sessionId: null,
        contextRecoveryReason: 'forked',
        mergedAt: null,
      },
      threadManager: createThreadManagerFake(mocks.threadManager),
    });

    expect(result).toEqual({
      effectivePrompt: expect.stringContaining(
        'USER (new message):\nUse email magic links instead.',
      ),
      effectiveSessionId: undefined,
      needsRecovery: true,
      recoveredImages: [],
    });
    expect(result.effectivePrompt).toContain('USER:\nImplement the login page');
    expect(result.effectivePrompt).toContain('ASSISTANT:\nI will implement it.');
    // The reason stays until the new agent reports its session, so a start
    // that fails before then rebuilds the history again.
    expect(mocks.threadManager.updateThread).toHaveBeenCalledWith('fork-1', { sessionId: null });
  });

  test('gives an interrupted first start the user request, not only `continue`', async () => {
    mocks.tm.getThread.mockResolvedValue({
      id: 't-1',
      sessionId: null,
      contextRecoveryReason: INTERRUPTED_BEFORE_SESSION,
      mergedAt: null,
    });
    mocks.tm.getThreadWithMessages.mockResolvedValue({
      messages: [
        { role: 'user', content: 'Fix the desktop snapshot', images: null, toolCalls: [] },
        { role: 'user', content: 'continue', author: 'funny:auto-resume', toolCalls: [] },
      ],
    });

    const result = await recoverThreadContext({
      threadId: 't-1',
      prompt: 'continue',
      thread: { sessionId: null, contextRecoveryReason: INTERRUPTED_BEFORE_SESSION },
      threadManager: createThreadManagerFake(mocks.threadManager),
    });

    expect(result.needsRecovery).toBe(true);
    expect(result.effectivePrompt).toContain('USER:\nFix the desktop snapshot');
  });

  test('sends again the screenshot of a request a usage limit cut before its answer', async () => {
    const screenshot = {
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: 'AAAA' },
    } as const;
    mocks.tm.getThread.mockResolvedValue({
      id: 't-2',
      sessionId: null,
      contextRecoveryReason: 'process_lost',
      mergedAt: null,
    });
    mocks.tm.getThreadWithMessages.mockResolvedValue({
      messages: [
        { role: 'user', content: 'Plot the retention', images: null, toolCalls: [] },
        { role: 'assistant', content: 'Done, the chart is up.', toolCalls: [] },
        { role: 'user', content: 'it looks wrong', images: [screenshot], toolCalls: [] },
        // The provider error the limit left: an assistant row with no text.
        { role: 'assistant', content: '', toolCalls: [{ name: 'ProviderError' }] },
        { role: 'user', content: 'Continue', toolCalls: [] },
      ],
    });

    const result = await recoverThreadContext({
      threadId: 't-2',
      prompt: 'Continue',
      thread: { sessionId: null, contextRecoveryReason: 'process_lost' },
      threadManager: createThreadManagerFake(mocks.threadManager),
    });

    expect(result.recoveredImages).toEqual([screenshot]);
  });

  test('does not send again an image the agent already answered', async () => {
    mocks.tm.getThread.mockResolvedValue({
      id: 't-3',
      sessionId: null,
      contextRecoveryReason: 'process_lost',
      mergedAt: null,
    });
    mocks.tm.getThreadWithMessages.mockResolvedValue({
      messages: [
        { role: 'user', content: 'look', images: [{ type: 'image' }], toolCalls: [] },
        { role: 'assistant', content: 'The axis is reversed.', toolCalls: [] },
      ],
    });

    const result = await recoverThreadContext({
      threadId: 't-3',
      prompt: 'fix it',
      thread: { sessionId: null, contextRecoveryReason: 'process_lost' },
      threadManager: createThreadManagerFake(mocks.threadManager),
    });

    expect(result.recoveredImages).toEqual([]);
  });
});

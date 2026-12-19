/**
 * The run wake from the `funny` MCP server (openspec project-orchestrator-tools,
 * D7): what subscribing sends for the granted thread, and what its answer says.
 */
import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { runWakeToolDefinitions } from '../../services/agent-run-wake-tools.js';

const request = vi.fn();
const tool = (name: string) =>
  runWakeToolDefinitions({ threadId: 'thread-orch', userId: 'alice' }, request).find(
    (definition) => definition.name === name,
  )!;
const textOf = (result: { content: Array<{ type: string; text?: string }> }) =>
  result.content[0]?.type === 'text' ? (result.content[0].text ?? '') : '';

beforeEach(() => request.mockReset());

describe('funny_factory_subscribe', () => {
  test('sends the defaults as zeros for the granted thread, and lists what already waits', async () => {
    request.mockResolvedValue({
      runs: 'all',
      wakes: 50,
      expiresAt: '2026-12-19T10:00:00.000Z',
      alreadyWaiting: [{ runId: 'r1', issueNumber: 12, state: 'waiting_human' }],
    });
    const result = await tool('funny_factory_subscribe').run({ threadId: 'other' }, undefined);
    expect(request).toHaveBeenCalledWith('data:factory_subscribe', {
      runIds: [],
      hours: 0,
      wakes: 0,
      threadId: 'thread-orch',
    });
    expect(textOf(result)).toContain('Subscribed to every run until 2026-12-19T10:00:00.000Z');
    expect(textOf(result)).toContain('run r1 (#12): waiting_human');
  });

  test("a refusal is a tool error with the server's words", async () => {
    request.mockResolvedValue({ error: 'refused', message: 'not available in a sandbox thread' });
    const result = await tool('funny_factory_subscribe').run({}, undefined);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('sandbox');
  });
});

describe('funny_factory_unsubscribe', () => {
  test('says whether there was a subscription', async () => {
    request.mockResolvedValue({ ended: true });
    expect(textOf(await tool('funny_factory_unsubscribe').run({}, undefined))).toBe(
      'The subscription ended.',
    );
  });
});

import { describe, expect, test } from 'bun:test';

import type { ContextBreakdown } from '@funny/shared';

import { ADDED_SINCE_UPDATE_ID, contextRows } from '@/lib/context-breakdown-rows';

function breakdown(): ContextBreakdown {
  return {
    model: 'claude-opus-5-6',
    totalTokens: 100_000,
    maxTokens: 400_000,
    percentage: 25,
    categories: [
      { id: 'system_prompt', name: 'System prompt', tokens: 5_000, kind: 'used' },
      { id: 'messages', name: 'Messages', tokens: 60_000, kind: 'used' },
      { id: 'mcp_tools', name: 'MCP tools', tokens: 35_000, kind: 'used' },
      { id: 'skills', name: 'Skills', tokens: 0, kind: 'used' },
      { id: 'autocompact_buffer', name: 'Autocompact buffer', tokens: 33_000, kind: 'buffer' },
      { id: 'free_space', name: 'Free space', tokens: 267_000, kind: 'free' },
      { id: 'mcp_tools_deferred', name: 'MCP tools (deferred)', tokens: 10_000, kind: 'deferred' },
      {
        id: 'system_tools_deferred',
        name: 'System tools (deferred)',
        tokens: 20_000,
        kind: 'deferred',
      },
    ],
    mcpServers: [],
    memoryFiles: [],
    capturedAt: '2026-12-21T10:00:00.000Z',
  };
}

const ids = (rows: { id?: string }[]) => rows.map((r) => r.id);

describe('contextRows', () => {
  test('orders content largest first, then the buffer and free space, and drops empty rows', () => {
    const { rows, deferred } = contextRows(breakdown());
    expect(ids(rows)).toEqual([
      'messages',
      'mcp_tools',
      'system_prompt',
      'autocompact_buffer',
      'free_space',
    ]);
    expect(ids(deferred)).toEqual(['system_tools_deferred', 'mcp_tools_deferred']);
  });

  test('without newer usage it shows the snapshot as is', () => {
    const r = contextRows(breakdown(), 100_000);
    expect(ids(r.rows)).not.toContain(ADDED_SINCE_UPDATE_ID);
    expect(r.usedTokens).toBe(100_000);
    expect(r.percentage).toBe(25);
  });

  test('context added since the snapshot is its own row, taken from the free space', () => {
    const r = contextRows(breakdown(), 160_000);
    const added = r.rows.find((row) => row.id === ADDED_SINCE_UPDATE_ID);
    expect(added).toMatchObject({ name: 'Added since update', tokens: 60_000, kind: 'used' });
    expect(r.rows.find((row) => row.id === 'free_space')?.tokens).toBe(207_000);
    expect(r.usedTokens).toBe(160_000);
    expect(r.percentage).toBe(40);
    // Sorted with the content rows: tied with Messages, ahead of MCP tools.
    expect(ids(r.rows).indexOf(ADDED_SINCE_UPDATE_ID)).toBeLessThan(
      ids(r.rows).indexOf('mcp_tools'),
    );
  });

  test('what was added never goes past the free space', () => {
    const r = contextRows(breakdown(), 900_000);
    expect(r.rows.find((row) => row.id === ADDED_SINCE_UPDATE_ID)?.tokens).toBe(267_000);
    expect(ids(r.rows)).not.toContain('free_space');
  });
});

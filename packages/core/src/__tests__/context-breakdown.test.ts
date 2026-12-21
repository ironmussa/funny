import { describe, expect, test } from 'bun:test';

import type { SDKControlGetContextUsageResponse } from '@anthropic-ai/claude-agent-sdk';

import { toContextBreakdown } from '../agents/context-breakdown.js';

function usage(
  overrides: Partial<SDKControlGetContextUsageResponse> = {},
): SDKControlGetContextUsageResponse {
  return {
    categories: [
      { id: 'messages', name: 'Messages', tokens: 377_600, color: 'blue', kind: 'used' },
      { id: 'free_space', name: 'Free space', tokens: 500_000, color: 'grey', kind: 'free' },
      {
        id: 'mcp_tools_deferred',
        name: 'MCP tools (deferred)',
        tokens: 46_700,
        color: 'grey',
        isDeferred: true,
        kind: 'deferred',
      },
    ],
    totalTokens: 466_400,
    maxTokens: 1_000_000,
    rawMaxTokens: 1_000_000,
    percentage: 47,
    gridRows: [],
    model: 'claude-opus-5-5',
    memoryFiles: [{ path: '/repo/CLAUDE.md', type: 'Project', tokens: 9_000 }],
    mcpTools: [
      { name: 'mcp__fallow__audit', serverName: 'fallow', tokens: 1_000 },
      { name: 'mcp__funny__watch', serverName: 'funny', tokens: 5_000 },
      { name: 'mcp__fallow__trace', serverName: 'fallow', tokens: 3_000 },
    ],
    agents: [],
    isAutoCompactEnabled: true,
    apiUsage: null,
    ...overrides,
  };
}

describe('toContextBreakdown', () => {
  test('keeps totals and category kinds, dropping render-only fields', () => {
    const at = new Date('2026-11-09T10:00:00.000Z');
    const b = toContextBreakdown(usage(), at);

    expect(b).toMatchObject({
      model: 'claude-opus-5-5',
      totalTokens: 466_400,
      maxTokens: 1_000_000,
      percentage: 47,
      capturedAt: '2026-11-09T10:00:00.000Z',
    });
    expect(b.categories).toEqual([
      { id: 'messages', name: 'Messages', tokens: 377_600, kind: 'used' },
      { id: 'free_space', name: 'Free space', tokens: 500_000, kind: 'free' },
      { id: 'mcp_tools_deferred', name: 'MCP tools (deferred)', tokens: 46_700, kind: 'deferred' },
    ]);
    expect(b.memoryFiles).toEqual([{ path: '/repo/CLAUDE.md', type: 'Project', tokens: 9_000 }]);
  });

  test('aggregates MCP tools per server, largest first', () => {
    expect(toContextBreakdown(usage()).mcpServers).toEqual([
      { name: 'funny', tools: 1, tokens: 5_000 },
      { name: 'fallow', tools: 2, tokens: 4_000 },
    ]);
  });

  test('omits the row id when an older CLI does not send it', () => {
    const b = toContextBreakdown(
      usage({ categories: [{ name: 'Messages', tokens: 10, color: 'blue', kind: 'used' }] }),
    );
    expect(b.categories).toEqual([{ name: 'Messages', tokens: 10, kind: 'used' }]);
  });

  test('keeps each MCP tool, by its short name, split into loaded and deferred', () => {
    const b = toContextBreakdown(
      usage({
        mcpTools: [
          { name: 'mcp__fallow__audit', serverName: 'fallow', tokens: 1_000 },
          { name: 'mcp__funny__watch', serverName: 'funny', tokens: 5_000, isLoaded: true },
          { name: 'mcp__fallow__trace', serverName: 'fallow', tokens: 3_000, isLoaded: false },
        ],
      }),
    );
    expect(b.mcpTools).toEqual([
      { name: 'watch', server: 'funny', tokens: 5_000, deferred: false },
      { name: 'trace', server: 'fallow', tokens: 3_000, deferred: true },
      { name: 'audit', server: 'fallow', tokens: 1_000, deferred: false },
    ]);
  });

  test('keeps skills, custom agents and deferred built-in tools, largest first', () => {
    const b = toContextBreakdown(
      usage({
        skills: {
          totalSkills: 2,
          includedSkills: 2,
          tokens: 300,
          skillFrontmatter: [
            { name: 'tdd', source: 'user', tokens: 100 },
            { name: 'pr', source: 'plugin', pluginName: 'mattpocock-skills', tokens: 200 },
          ],
        },
        agents: [{ agentType: 'Explore', source: 'built-in', tokens: 400 }],
        deferredBuiltinTools: [
          { name: 'WebFetch', tokens: 50, isLoaded: false },
          { name: 'Monitor', tokens: 90, isLoaded: true },
        ],
      }),
    );
    expect(b.skills).toEqual([
      { name: 'pr', source: 'mattpocock-skills', tokens: 200 },
      { name: 'tdd', source: 'user', tokens: 100 },
    ]);
    expect(b.agents).toEqual([{ name: 'Explore', source: 'built-in', tokens: 400 }]);
    expect(b.deferredSystemTools).toEqual([{ name: 'WebFetch', tokens: 50 }]);
  });

  test('bounds each detail list so the snapshot stays small', () => {
    const many = Array.from({ length: 500 }, (_, i) => ({
      name: `mcp__s__t${i}`,
      serverName: 's',
      tokens: i,
    }));
    expect(toContextBreakdown(usage({ mcpTools: many })).mcpTools).toHaveLength(200);
  });
});

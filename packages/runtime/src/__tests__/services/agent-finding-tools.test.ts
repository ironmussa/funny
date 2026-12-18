/**
 * A factory run's findings from the `funny` MCP server (openspec
 * project-orchestrator-tools, D8): offered only to the thread implementing a
 * run, the thread comes from the grant, and a refusal is a tool error.
 */
import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  dismissFindingToolDefinition,
  reportFindingToolDefinition,
} from '../../services/agent-finding-tools.js';
import { watchToolDefinitions } from '../../services/agent-watch-tool.js';
import { canReportFindings } from '../../services/thread-context.js';

const request = vi.fn();
const ctx = { threadId: 'thread-impl', userId: 'alice' };

const textOf = (result: { content: Array<{ type: string; text?: string }> }) =>
  result.content[0]?.type === 'text' ? (result.content[0].text ?? '') : '';

beforeEach(() => request.mockReset());

describe('who is offered funny_factory_report_finding', () => {
  const base = { projectId: 'p1', isScratch: false, runtime: 'local' };
  test('the thread the factory started to implement a run, in a sandbox or not', () => {
    expect(canReportFindings({ ...base, source: 'factory', readOnly: false })).toBe(true);
    expect(canReportFindings({ ...base, source: 'factory', runtime: 'sandbox' })).toBe(true);
  });
  test("not a role thread, a member's thread or a scratch thread", () => {
    expect(canReportFindings({ ...base, source: 'factory', readOnly: true })).toBe(false);
    expect(canReportFindings({ ...base, source: 'web' })).toBe(false);
    expect(
      canReportFindings({ ...base, source: 'factory', isScratch: true, projectId: null }),
    ).toBe(false);
    expect(canReportFindings(undefined)).toBe(false);
  });
  test('the funny server lists it only when the grant says so', () => {
    const names = (grant: { findingReports?: boolean }) =>
      watchToolDefinitions({ ...ctx, ...grant }).map((tool) => tool.name);
    expect(names({ findingReports: true })).toContain('funny_factory_report_finding');
    expect(names({})).not.toContain('funny_factory_report_finding');
  });
});

describe('funny_factory_report_finding', () => {
  test('sends the finding for the granted thread, never another', async () => {
    request.mockResolvedValue({ finding: { id: 'f1' } });
    const result = await reportFindingToolDefinition(ctx, request).run(
      { kind: 'flaky-test', title: 'Flaky e2e', paths: ['e2e/a.spec.ts'], threadId: 'other' },
      undefined,
    );
    expect(request).toHaveBeenCalledWith('data:factory_report_finding', {
      kind: 'flaky-test',
      title: 'Flaky e2e',
      detail: '',
      paths: ['e2e/a.spec.ts'],
      threadId: 'thread-impl',
    });
    expect(textOf(result)).toContain('Recorded finding f1');
  });

  test("a refusal is a tool error with the server's words", async () => {
    request.mockResolvedValue({ error: 'refused', message: 'This run already holds 10 findings.' });
    const result = await reportFindingToolDefinition(ctx, request).run(
      { kind: 'bug', title: 't' },
      undefined,
    );
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('10 findings');
  });
});

describe('funny_factory_dismiss_finding', () => {
  test('sends the finding and the reason', async () => {
    request.mockResolvedValue({ finding: { id: 'f1' } });
    await dismissFindingToolDefinition(ctx, request).run(
      { findingId: 'f1', reason: 'dup of #40' },
      undefined,
    );
    expect(request).toHaveBeenCalledWith('data:factory_dismiss_finding', {
      findingId: 'f1',
      reason: 'dup of #40',
      threadId: 'thread-impl',
    });
  });
});

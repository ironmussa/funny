import { afterAll, describe, expect, test, vi, mock } from 'bun:test';

const mocks = (() => ({ closeForThread: vi.fn(async () => {}) }))();

mock.module('../../services/browser-session-manager.js', () => ({
  browserSessionManager: { closeForThread: mocks.closeForThread },
}));

import {
  grantAgentMcpHttp,
  hasAgentMcpHttpGrant,
  stopAgentMcpHttp,
} from '../../services/agent-mcp-http.js';
import {
  browserSessionThreadArchivedHandler,
  browserSessionThreadDeletedHandler,
  createBrowserSessionThreadArchivedHandler,
} from '../../services/handlers/browser-session-lifecycle-handler.js';
import { createHandlerContext } from '../helpers/builders-handlers.js';

const ctx = createHandlerContext();
const lifecycle = { threadId: 't1', projectId: 'p1', userId: 'u1', worktreePath: null, cwd: '/x' };

describe('browser session lifecycle handlers', () => {
  test('thread deletion closes the thread session', async () => {
    await browserSessionThreadDeletedHandler.action(
      { threadId: 't1', projectId: 'p1', userId: 'u1' },
      ctx,
    );
    expect(mocks.closeForThread).toHaveBeenCalledWith('u1', 't1');
  });

  test('only archiving triggers a close on stage change', () => {
    const filter = browserSessionThreadArchivedHandler.filter!;
    expect(filter({ ...lifecycle, fromStage: 'review', toStage: 'archived' }, ctx)).toBe(true);
    expect(filter({ ...lifecycle, fromStage: 'backlog', toStage: 'in_progress' }, ctx)).toBe(false);
  });

  describe('agent MCP token on archive', () => {
    afterAll(() => stopAgentMcpHttp());
    const spec = { name: 'archive-test', instructions: () => '', tools: () => [] };
    const archived = { ...lifecycle, fromStage: 'review' as const, toStage: 'archived' as const };

    test('is revoked when no agent process of the thread is alive', async () => {
      grantAgentMcpHttp(spec, { threadId: 't1', userId: 'u1' });
      const handler = createBrowserSessionThreadArchivedHandler(() => false);
      await handler.action(archived, ctx);
      expect(hasAgentMcpHttpGrant('t1')).toBe(false);
    });

    test('is kept while the thread still has a live agent process', async () => {
      grantAgentMcpHttp(spec, { threadId: 't1', userId: 'u1' });
      const handler = createBrowserSessionThreadArchivedHandler(() => true);
      await handler.action(archived, ctx);
      expect(hasAgentMcpHttpGrant('t1')).toBe(true);
    });

    test('a later start is granted a new token', () => {
      const first = grantAgentMcpHttp(spec, { threadId: 't2', userId: 'u1' });
      createBrowserSessionThreadArchivedHandler(() => false).action(
        { ...archived, threadId: 't2' },
        ctx,
      );
      const second = grantAgentMcpHttp(spec, { threadId: 't2', userId: 'u1' });
      expect(second.headers.Authorization).not.toBe(first.headers.Authorization);
    });
  });
});

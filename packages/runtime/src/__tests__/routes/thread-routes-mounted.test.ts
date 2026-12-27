import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { ClaudeCodeStartError } from '@funny/core/agents/claude-executable';
import { Hono } from 'hono';
import { errAsync, okAsync } from 'neverthrow';

import { DataRequestTimeoutError } from '../../lib/data-request-timeout-error.js';
import { log } from '../../lib/logger.js';
import { handleError } from '../../middleware/error-handler.js';
import { ThreadServiceError, toThreadServiceError } from '../../services/thread-service/helpers.js';
import type { HonoEnv } from '../../types/hono-env.js';

const mocks = (() => ({
  getThread: vi.fn(),
  updateToolCallOutput: vi.fn(),
  isProjectInOrg: vi.fn(),
  getThreadEvents: vi.fn(),
  listQueue: vi.fn(),
  createIdleThread: vi.fn(),
  createAndStartThread: vi.fn(),
  sendMessage: vi.fn(),
  stopThread: vi.fn(),
  forkThread: vi.fn(),
  uploadFile: vi.fn(),
  rewindCode: vi.fn(),
  forkAndRewind: vi.fn(),
  convertToWorktree: vi.fn(),
  approveToolCall: vi.fn(),
  respondPermissionRequest: vi.fn(),
  cancelQueuedMessage: vi.fn(),
  updateQueuedMessage: vi.fn(),
  inspectWorktree: vi.fn(),
  restoreWorktree: vi.fn(),
  continueInNewWorktree: vi.fn(),
}))();

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

mock.module('../../lib/telemetry.js', () => ({
  metric: vi.fn(),
  startSpan: vi.fn(() => ({ end: vi.fn() })),
}));

mock.module('../../middleware/tracing.js', () => ({
  requestSpan: vi.fn(() => ({ end: vi.fn() })),
}));

mock.module('../../services/thread-manager.js', () => ({
  getThread: mocks.getThread,
  updateToolCallOutput: mocks.updateToolCallOutput,
}));

mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({
    projects: { isProjectInOrg: mocks.isProjectInOrg },
    threadEvents: { getThreadEvents: mocks.getThreadEvents },
    messageQueue: { listQueue: mocks.listQueue },
  }),
}));

mock.module('../../services/thread-service/create.js', () => ({
  createIdleThread: mocks.createIdleThread,
  createAndStartThread: mocks.createAndStartThread,
}));

mock.module('../../services/thread-service/messaging.js', () => ({
  sendMessage: mocks.sendMessage,
  stopThread: mocks.stopThread,
  approveToolCall: mocks.approveToolCall,
  respondPermissionRequest: mocks.respondPermissionRequest,
  cancelQueuedMessage: mocks.cancelQueuedMessage,
  updateQueuedMessage: mocks.updateQueuedMessage,
}));

mock.module('../../services/thread-service/fork.js', () => ({
  forkThread: mocks.forkThread,
}));

mock.module('../../services/thread-service/upload.js', () => ({
  uploadFile: mocks.uploadFile,
}));

mock.module('../../services/thread-service/rewind.js', () => ({
  forkAndRewind: mocks.forkAndRewind,
  rewindCode: mocks.rewindCode,
}));

mock.module('../../services/thread-service/update.js', () => ({
  convertToWorktree: mocks.convertToWorktree,
}));

mock.module('../../services/thread-service/worktree-recovery.js', () => ({
  worktreeRecovery: {
    inspect: mocks.inspectWorktree,
    restore: mocks.restoreWorktree,
    continueInNewWorktree: mocks.continueInNewWorktree,
  },
}));

import { threadRoutes } from '../../routes/threads.js';
import { preparationStatus } from '../../services/thread-service/preparation-status.js';

const baseThread = {
  id: 't1',
  projectId: 'p1',
  userId: 'user-1',
  title: 'Thread',
  status: 'idle',
  mode: 'local',
  model: 'sonnet',
};

function makeApp(userId = 'user-1', organizationId: string | null = null) {
  const app = new Hono<HonoEnv>();
  app.use('*', async (c, next) => {
    c.set('userId', userId);
    c.set('organizationId', organizationId);
    return next();
  });
  app.route('/api/threads', threadRoutes);
  return app;
}

describe('threadRoutes (mounted)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isProjectInOrg.mockResolvedValue(false);
    mocks.getThread.mockResolvedValue(baseThread);
    mocks.getThreadEvents.mockResolvedValue([{ id: 'ev-1', type: 'status' }]);
    mocks.listQueue.mockResolvedValue({ messages: [], queuedCount: 0 });
    mocks.updateToolCallOutput.mockResolvedValue(undefined);
    mocks.createIdleThread.mockResolvedValue(okAsync({ id: 'idle-1', status: 'idle' }));
    mocks.createAndStartThread.mockResolvedValue(
      okAsync({ id: 'new-1', status: 'running', title: 'New thread' }),
    );
    mocks.sendMessage.mockResolvedValue(okAsync({ ok: true, queued: false }));
    mocks.stopThread.mockResolvedValue(okAsync(undefined));
    mocks.forkThread.mockResolvedValue(okAsync({ id: 'fork-1', title: 'Fork' }));
    mocks.uploadFile.mockResolvedValue(okAsync({ path: '/tmp/upload.txt' }));
    mocks.rewindCode.mockResolvedValue(okAsync({ ok: true }));
    mocks.forkAndRewind.mockResolvedValue(okAsync({ id: 'fork-rewind-1' }));
    mocks.convertToWorktree.mockResolvedValue(okAsync(undefined));
    mocks.approveToolCall.mockResolvedValue(undefined);
    mocks.respondPermissionRequest.mockResolvedValue(okAsync(undefined));
    mocks.cancelQueuedMessage.mockResolvedValue(okAsync({ queuedCount: 0 }));
    mocks.updateQueuedMessage.mockResolvedValue(
      okAsync({ queuedCount: 1, queuedMessage: { id: 'q1', content: 'updated' } }),
    );
  });

  test('POST /idle creates an idle thread', async () => {
    const res = await makeApp().request('/api/threads/idle', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'p1', title: 'Draft', mode: 'local' }),
    });
    expect(res.status).toBe(201);
    expect(mocks.createIdleThread).toHaveBeenCalled();
  });

  test('POST /idle returns 400 on invalid body', async () => {
    const res = await makeApp().request('/api/threads/idle', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'p1' }),
    });
    expect(res.status).toBe(400);
    expect(mocks.createIdleThread).not.toHaveBeenCalled();
  });

  test('POST / creates and starts a thread', async () => {
    const res = await makeApp().request('/api/threads', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p1',
        model: 'sonnet',
        mode: 'local',
        prompt: 'hello',
      }),
    });
    expect(res.status).toBe(201);
    expect((await res.json()).id).toBe('new-1');
  });

  test('POST / without a model leaves provider, model and permission mode to the project', async () => {
    // The issue factory sends none: a route default (DEFAULT_MODEL) used to
    // win over the project's default model in `resolveRunDefaults`.
    const res = await makeApp().request('/api/threads', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'p1', mode: 'local', prompt: 'hello', source: 'factory' }),
    });
    expect(res.status).toBe(201);
    const params = mocks.createAndStartThread.mock.calls.at(-1)![0];
    expect(params.model).toBeUndefined();
    expect(params.provider).toBeUndefined();
    expect(params.permissionMode).toBeUndefined();
  });

  test('POST / returns service error status from ThreadServiceError', async () => {
    mocks.createAndStartThread.mockResolvedValue(
      errAsync(new ThreadServiceError('project missing', 404)),
    );

    const res = await makeApp().request('/api/threads', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p1',
        mode: 'local',
        prompt: 'hello',
      }),
    });
    expect(res.status).toBe(404);
  });

  test('POST /:id/message sends a follow-up message', async () => {
    const res = await makeApp().request('/api/threads/t1/message', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'follow up' }),
    });
    expect(res.status).toBe(200);
    expect(mocks.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: 't1', content: 'follow up' }),
    );
  });

  test('POST /:id/stop stops the agent', async () => {
    const res = await makeApp().request('/api/threads/t1/stop', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(mocks.stopThread).toHaveBeenCalledWith('t1');
  });

  // Issue #816: the service wraps what it rejects with; the timeout must not become a 500.
  test('POST /:id/stop answers 504 when a data operation of the stop timed out', async () => {
    mocks.stopThread.mockReturnValue(
      errAsync(
        toThreadServiceError(
          new DataRequestTimeoutError(
            'data:get_thread',
            'Data request timed out (data:get_thread)',
          ),
        ),
      ),
    );
    const app = makeApp();
    app.onError(handleError);
    const res = await app.request('/api/threads/t1/stop', { method: 'POST' });
    expect(res.status).toBe(504);
    expect(await res.json()).toEqual({
      error: 'The server did not answer in time. Please try again.',
    });
  });

  test('POST /:id/fork forks at a message', async () => {
    const res = await makeApp().request('/api/threads/t1/fork', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messageId: 'm1', title: 'Fork title' }),
    });
    expect(res.status).toBe(201);
    expect(mocks.forkThread).toHaveBeenCalled();
  });

  test('POST /:id/rewind rewinds code in place', async () => {
    const res = await makeApp().request('/api/threads/t1/rewind', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messageId: 'm1' }),
    });
    expect(res.status).toBe(200);
    expect(mocks.rewindCode).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: 't1', messageId: 'm1' }),
    );
  });

  test('POST /:id/fork-and-rewind forks then rewinds', async () => {
    const res = await makeApp().request('/api/threads/t1/fork-and-rewind', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messageId: 'm1', title: 'Rewound fork' }),
    });
    expect(res.status).toBe(201);
    expect(mocks.forkAndRewind).toHaveBeenCalled();
  });

  test('POST /:id/convert-to-worktree converts a local thread', async () => {
    const res = await makeApp().request('/api/threads/t1/convert-to-worktree', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseBranch: 'main' }),
    });
    expect(res.status).toBe(200);
    expect(mocks.convertToWorktree).toHaveBeenCalledWith('t1', 'user-1', 'main');
  });

  test('POST /:id/approve-tool approves a pending tool', async () => {
    const res = await makeApp().request('/api/threads/t1/approve-tool', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ toolName: 'Write', approved: true }),
    });
    expect(res.status).toBe(200);
    expect(mocks.approveToolCall).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: 't1', toolName: 'Write', approved: true }),
    );
  });

  test('POST /:id/permission-requests/:requestId/respond forwards a structured decision', async () => {
    const requestId = '3b9686df-0631-46d4-a769-8e0c81659890';
    const res = await makeApp().request(
      `/api/threads/t1/permission-requests/${requestId}/respond`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ decision: 'allow_once' }),
      },
    );

    expect(res.status).toBe(200);
    expect(mocks.respondPermissionRequest).toHaveBeenCalledWith({
      threadId: 't1',
      userId: 'user-1',
      requestId,
      decision: 'allow_once',
    });
  });

  test('POST /:id/permission-requests/:requestId/respond returns the service stale conflict', async () => {
    mocks.respondPermissionRequest.mockResolvedValue(
      errAsync(new ThreadServiceError('This permission request is no longer active.', 409)),
    );
    const requestId = '3b9686df-0631-46d4-a769-8e0c81659890';
    const res = await makeApp().request(
      `/api/threads/t1/permission-requests/${requestId}/respond`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ decision: 'deny' }),
      },
    );

    expect(res.status).toBe(409);
  });

  test('PATCH /:id/tool-calls/:toolCallId persists tool output', async () => {
    const res = await makeApp().request('/api/threads/t1/tool-calls/tc-1', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ output: 'done' }),
    });
    expect(res.status).toBe(200);
    expect(mocks.updateToolCallOutput).toHaveBeenCalledWith('tc-1', 'done');
  });

  test('PATCH tool-calls returns 400 when output is missing', async () => {
    const res = await makeApp().request('/api/threads/t1/tool-calls/tc-1', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });

  test('GET /:id/events returns thread events', async () => {
    const res = await makeApp().request('/api/threads/t1/events');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ events: [{ id: 'ev-1', type: 'status' }] });
  });

  describe('GET /:id/setup-status (worktree-setup-queue)', () => {
    test('answers the queue place of a preparation that waits', async () => {
      preparationStatus.begin('t1');
      preparationStatus.queued('t1', 'setup', 2);
      const res = await makeApp().request('/api/threads/t1/setup-status');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ phase: 'queued', queue: 'setup', position: 2 });
      preparationStatus.end('t1', 'done');
      const done = await makeApp().request('/api/threads/t1/setup-status');
      expect(await done.json()).toEqual({ phase: 'done' });
    });

    test('is unknown without a record (a runner restart)', async () => {
      mocks.getThread.mockResolvedValue({ ...baseThread, id: 't2' });
      const res = await makeApp().request('/api/threads/t2/setup-status');
      expect(await res.json()).toEqual({ phase: 'unknown' });
    });

    test("another user's thread is refused, like every thread route", async () => {
      const res = await makeApp('user-2').request('/api/threads/t1/setup-status');
      expect(res.status).toBe(403);
    });
  });

  test('GET /:id/queue lists queued messages', async () => {
    mocks.listQueue.mockResolvedValue({
      messages: [{ id: 'q1', content: 'wait' }],
      queuedCount: 1,
    });

    const res = await makeApp().request('/api/threads/t1/queue');
    expect(res.status).toBe(200);
    expect((await res.json()).queuedCount).toBe(1);
  });

  test('DELETE /:id/queue/:messageId cancels a queued message', async () => {
    const res = await makeApp().request('/api/threads/t1/queue/q1', { method: 'DELETE' });
    expect(res.status).toBe(200);
    expect(mocks.cancelQueuedMessage).toHaveBeenCalledWith('t1', 'q1');
  });

  test('PATCH /:id/queue/:messageId updates queued content', async () => {
    const res = await makeApp().request('/api/threads/t1/queue/q1', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'updated prompt' }),
    });
    expect(res.status).toBe(200);
    expect(mocks.updateQueuedMessage).toHaveBeenCalledWith('t1', 'q1', 'updated prompt');
  });

  test('POST /:id/upload writes an attachment', async () => {
    const res = await makeApp().request('/api/threads/t1/upload', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        provider: 'claude',
        filename: 'note.txt',
        contentBase64: Buffer.from('hi').toString('base64'),
      }),
    });
    expect(res.status).toBe(200);
    expect(mocks.uploadFile).toHaveBeenCalled();
  });

  test('returns 403 when thread belongs to another user', async () => {
    mocks.getThread.mockResolvedValue({ ...baseThread, userId: 'user-2' });

    const res = await makeApp().request('/api/threads/t1/stop', { method: 'POST' });
    expect(res.status).toBe(403);
    expect(mocks.stopThread).not.toHaveBeenCalled();
  });

  // Regression: an org member could stop another user's thread just because
  // its project was shared with the org. Threads are private.
  test('rejects an org member on a thread of a project shared with the org', async () => {
    mocks.getThread.mockResolvedValue({ ...baseThread, userId: 'user-2' });
    mocks.isProjectInOrg.mockResolvedValue(true);

    const res = await makeApp('user-1', 'org-1').request('/api/threads/t1/stop', {
      method: 'POST',
    });
    expect(res.status).toBe(403);
    expect(mocks.stopThread).not.toHaveBeenCalled();
  });

  test('returns 404 when thread does not exist', async () => {
    mocks.getThread.mockResolvedValue(null);

    const res = await makeApp().request('/api/threads/missing/stop', { method: 'POST' });
    expect(res.status).toBe(404);
  });

  test('POST /:id/message returns 400 on invalid body', async () => {
    const res = await makeApp().request('/api/threads/t1/message', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  test('POST /:id/message propagates service errors', async () => {
    mocks.sendMessage.mockResolvedValue(errAsync(new ThreadServiceError('agent busy', 409)));

    const res = await makeApp().request('/api/threads/t1/message', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'follow up' }),
    });
    expect(res.status).toBe(409);
  });

  test('POST / answers a start refused for its Claude Code with what to do', async () => {
    mocks.createAndStartThread.mockResolvedValue(
      errAsync(
        new ClaudeCodeStartError(
          'claude-code-missing',
          'Claude Code was not found on this runner. Install it from the provider settings.',
        ),
      ),
    );

    const res = await makeApp().request('/api/threads', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p1',
        mode: 'local',
        prompt: 'hello',
      }),
    });
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toContain('Claude Code was not found on this runner');
  });

  test('POST /:id/stop returns 500 when stop fails', async () => {
    mocks.stopThread.mockResolvedValue(errAsync(new ThreadServiceError('stop failed', 500)));

    const res = await makeApp().request('/api/threads/t1/stop', { method: 'POST' });
    expect(res.status).toBe(500);
  });

  describe('POST /:id/message steer-share delegation (H6)', () => {
    /** A non-owner sharee carrying a verified steer grant for thread t1. */
    function makeSteerApp() {
      const app = new Hono<HonoEnv>();
      app.use('*', async (c, next) => {
        c.set('userId', 'sharee-1');
        c.set('organizationId', null);
        c.set('shareLevel', 'steer');
        c.set('onBehalfOfThread', 't1');
        return next();
      });
      app.route('/api/threads', threadRoutes);
      return app;
    }

    const settingsChangingBody = {
      content: 'please continue',
      provider: 'claude',
      model: 'opus',
      permissionMode: 'auto',
      effort: 'max',
      allowedTools: ['Bash'],
      disallowedTools: [],
      baseBranch: 'main',
      forceQueue: true,
      fileReferences: [{ path: 'src/a.ts' }],
    };

    test('strips settings-changing fields so they are never persisted', async () => {
      const res = await makeSteerApp().request('/api/threads/t1/message', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(settingsChangingBody),
      });
      expect(res.status).toBe(200);
      expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
      const params = mocks.sendMessage.mock.calls[0][0];
      expect(params).toMatchObject({
        threadId: 't1',
        userId: 'sharee-1',
        content: 'please continue',
        forceQueue: true,
        fileReferences: [{ path: 'src/a.ts' }],
      });
      for (const key of [
        'provider',
        'model',
        'permissionMode',
        'effort',
        'allowedTools',
        'disallowedTools',
        'baseBranch',
      ]) {
        expect(params[key]).toBeUndefined();
      }
    });

    test('refuses shell escapes from a sharee', async () => {
      const res = await makeSteerApp().request('/api/threads/t1/message', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: '!cat ~/.ssh/id_rsa' }),
      });
      expect(res.status).toBe(403);
      expect(mocks.sendMessage).not.toHaveBeenCalled();
    });

    test('the owner keeps full control of thread settings', async () => {
      const res = await makeApp().request('/api/threads/t1/message', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(settingsChangingBody),
      });
      expect(res.status).toBe(200);
      expect(mocks.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ permissionMode: 'auto' }),
      );
      // The lists a browser sends are not used: the thread's tool policy decides.
      const params = mocks.sendMessage.mock.calls[0][0];
      expect(params.allowedTools).toBeUndefined();
      expect(params.disallowedTools).toBeUndefined();
    });

    test('a trusted creator on the server sets lists for the start with toolOverride', async () => {
      const res = await makeApp().request('/api/threads/t1/message', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          content: 'next step',
          allowedTools: ['Edit'],
          toolOverride: { disallowedTools: ['Bash'] },
        }),
      });
      expect(res.status).toBe(200);
      const params = mocks.sendMessage.mock.calls[0][0];
      expect(params.allowedTools).toBeUndefined();
      expect(params.disallowedTools).toEqual(['Bash']);
      expect(params.toolOverride).toBeUndefined();
    });
  });

  test('POST /:id/message rejects a baseBranch that looks like a git option (M7)', async () => {
    const res = await makeApp().request('/api/threads/t1/message', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'hi', baseBranch: '--output=x' }),
    });
    expect(res.status).toBe(400);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  test('POST /:id/fork returns 400 on invalid body', async () => {
    const res = await makeApp().request('/api/threads/t1/fork', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'no message id' }),
    });
    expect(res.status).toBe(400);
    expect(mocks.forkThread).not.toHaveBeenCalled();
  });

  describe('missing worktree', () => {
    const goneThread = {
      ...baseThread,
      mode: 'worktree',
      worktreePath: '/nonexistent/funny-test/gone-worktree',
    };
    const restorable = { state: 'restorable', worktreePath: goneThread.worktreePath };

    test('POST /:id/message refuses a thread whose checkout is gone, starting nothing', async () => {
      mocks.getThread.mockResolvedValue(goneThread);
      const res = await makeApp().request('/api/threads/t1/message', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: 'follow up' }),
      });
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe('worktree-missing');
      expect(mocks.sendMessage).not.toHaveBeenCalled();
    });

    test.each([
      ['completed', 409],
      ['setting_up', 200],
    ])('a %s thread without a worktree path answers %i to a message', async (status, code) => {
      mocks.getThread.mockResolvedValue({ ...goneThread, worktreePath: null, status });
      const res = await makeApp().request('/api/threads/t1/message', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: 'follow up' }),
      });
      expect(res.status).toBe(code);
      if (code === 409) expect((await res.json()).code).toBe('worktree-missing');
    });

    describe('log level of a failed message', () => {
      const settingUp = { ...goneThread, worktreePath: null, status: 'setting_up' };
      const sendTo = (thread: typeof baseThread | typeof settingUp) => {
        mocks.getThread.mockResolvedValue(thread);
        return makeApp().request('/api/threads/t1/message', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ content: 'follow up' }),
        });
      };

      test('a removed worktree is refused with a warning, not an error', async () => {
        const res = await sendTo({ ...goneThread, worktreePath: null, status: 'completed' });
        expect(res.status).toBe(409);
        expect((await res.json()).code).toBe('worktree-missing');
        expect(mocks.sendMessage).not.toHaveBeenCalled();
        expect(log.warn).toHaveBeenCalledTimes(1);
        expect(log.warn).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({ namespace: 'agent', threadId: 't1' }),
        );
        expect(log.error).not.toHaveBeenCalled();
      });

      test('sendMessage finding no worktree is a warning, with the same answer', async () => {
        const message = 'Worktree thread t1 has no worktreePath';
        mocks.sendMessage.mockResolvedValue(
          errAsync(new ThreadServiceError(message, 400, 'worktree-missing')),
        );
        const res = await sendTo(settingUp);
        expect(res.status).toBe(400);
        expect((await res.json()).error).toBe(message);
        expect(log.warn).toHaveBeenCalledTimes(1);
        expect(log.warn).toHaveBeenCalledWith('Failed to send message', {
          namespace: 'agent',
          threadId: 't1',
          error: message,
        });
        expect(log.error).not.toHaveBeenCalled();
      });

      test.each([
        ['a plain Error', new Error('boom'), 500],
        ['a 500 of the service', new ThreadServiceError('boom', 500), 500],
        ['a missing project', new ThreadServiceError('boom', 400, 'project-required'), 400],
        // The kind decides, never the text.
        ['the same text without a kind', new ThreadServiceError('has no worktreePath', 400), 400],
      ])('%s is still logged as an error', async (_name, error, status) => {
        mocks.sendMessage.mockResolvedValue(errAsync(error));
        const res = await sendTo(baseThread);
        expect(res.status).toBe(status);
        expect(log.error).toHaveBeenCalledWith('Failed to send message', {
          namespace: 'agent',
          threadId: 't1',
          error: error.message,
        });
        expect(log.warn).not.toHaveBeenCalled();
      });
    });

    test('GET /:id/worktree-state answers the state', async () => {
      mocks.inspectWorktree.mockReturnValue(okAsync(restorable));
      const res = await makeApp().request('/api/threads/t1/worktree-state');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(restorable);
      expect(mocks.inspectWorktree).toHaveBeenCalledWith('t1');
    });

    test('POST /:id/worktree/restore answers the new state, or the refusal', async () => {
      mocks.restoreWorktree.mockReturnValue(okAsync({ state: 'present' }));
      const ok = await makeApp().request('/api/threads/t1/worktree/restore', { method: 'POST' });
      expect(await ok.json()).toEqual({ state: 'present' });

      mocks.restoreWorktree.mockReturnValue(
        errAsync(new ThreadServiceError('cannot be restored now', 409)),
      );
      const refused = await makeApp().request('/api/threads/t1/worktree/restore', {
        method: 'POST',
      });
      expect(refused.status).toBe(409);
    });

    test('POST /:id/worktree/continue continues in a new worktree', async () => {
      mocks.continueInNewWorktree.mockReturnValue(okAsync({ state: 'present' }));
      const res = await makeApp().request('/api/threads/t1/worktree/continue', { method: 'POST' });
      expect(res.status).toBe(200);
      expect(mocks.continueInNewWorktree).toHaveBeenCalledWith('t1');
    });
  });
});

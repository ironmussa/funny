import { describe, expect, test } from 'bun:test';

import type { SandboxVariant } from '@funny/shared/sandbox-variant';
import { err, errAsync, ok, okAsync } from 'neverthrow';

import type { SandboxErrorEventData } from '../../../services/thread-sandboxes/sandbox-events.js';
import type { SandboxLaunchRequest } from '../../../services/thread-sandboxes/sandbox-launch.js';
import type { SandboxQueueEntry } from '../../../services/thread-sandboxes/sandbox-queue.js';
import {
  createSandboxThreadLauncher,
  type NewSandboxThreadRow,
  type FirstMessage,
  type RetryableSandboxThread,
} from '../../../services/thread-sandboxes/sandbox-thread.js';
import type { ProvisionError } from '../../../services/thread-sandboxes/thread-sandbox-service.js';

const queueEntry = (
  { threadId, userId, connectionId }: SandboxLaunchRequest,
  payload: SandboxQueueEntry['payload'],
): SandboxQueueEntry => ({
  threadId,
  userId,
  connectionId,
  kind: 'create',
  rank: 0,
  queuedAt: '2026-11-01T00:00:00.000Z',
  payload,
});

function setup(
  opts: {
    project?: { path: string } | { refused: 403 } | null;
    refusal?: { code: string; message: string };
    provisionError?: ProvisionError;
    /** The request itself is refused: nothing joins the line. */
    enqueueError?: ProvisionError;
    messageFails?: boolean;
    projectSandbox?: { connectionId: string; sizeId: string; variant: SandboxVariant } | null;
    thread?: RetryableSandboxThread | null;
    /** The thread already has a message, so saveFirstMessage saves nothing. */
    hasMessages?: boolean;
    /** Images saved with the thread's first message. */
    firstImages?: unknown[];
    previousSandbox?: {
      connectionId: string;
      sizeId: string | null;
      variant: string;
      repoUrl: string | null;
      state?: string;
    } | null;
  } = {},
) {
  const inserted: NewSandboxThreadRow[] = [];
  const prepared: SandboxLaunchRequest[] = [];
  const messages: Array<{ userId: string; threadId: string; body: Record<string, unknown> }> = [];
  const failed: Array<[string, SandboxErrorEventData]> = [];
  const events: string[] = [];
  const recorded: FirstMessage[] = [];
  const line: Array<{ threadId: string; fromPerson?: boolean }> = [];
  const left: unknown[] = [];
  const launcher = createSandboxThreadLauncher({
    findAccessibleProject: async (userId, projectId) =>
      opts.project !== undefined
        ? opts.project
        : userId === 'alice' && projectId === 'p1'
          ? { path: '/home/alice/app' }
          : null,
    projectSandbox: async (userId, projectId) =>
      userId === 'alice' && projectId === 'p1' ? (opts.projectSandbox ?? null) : null,
    prepare: async (req) => {
      prepared.push(req);
      if (opts.refusal) return err(opts.refusal);
      return ok({
        repoUrl: 'https://github.com/acme/app.git',
        // A line with a free place: the gate starts it at once.
        enqueue: async (messages, options) => {
          if (opts.enqueueError) return err(opts.enqueueError);
          line.push({ threadId: req.threadId, fromPerson: options?.fromPerson });
          const entry = queueEntry(req, messages);
          await (opts.provisionError
            ? launcher.starter.fail(entry, 'setup', opts.provisionError)
            : launcher.starter.deliver(entry));
          return ok(undefined);
        },
      });
    },
    insertThread: async (row) => {
      inserted.push(row);
    },
    loadThread: async (id) => ({ id, status: 'setting_up' }),
    findOwnedThread: async (userId, threadId) =>
      userId === 'alice' && threadId === 't-failed' ? (opts.thread ?? null) : null,
    previousSandbox: async () =>
      opts.previousSandbox ? { state: 'failed', ...opts.previousSandbox } : null,
    saveFirstMessage: async (input) => {
      if (opts.hasMessages) return null;
      events.push(`first-message:${input.threadId}`);
      recorded.push(input);
      return 'm-first';
    },
    saveMessage: async (input) => {
      events.push(`saved:${input.threadId}`);
      recorded.push(input);
      return 'm-saved';
    },
    firstMessageImages: async (id) => (id === 't-failed' ? (opts.firstImages ?? null) : null),
    markSettingUp: async (id) => {
      events.push(`setting_up:${id}`);
    },
    markReady: async (id, { newSession }) => {
      events.push(newSession ? `ready-new-session:${id}` : `ready:${id}`);
    },
    markHeld: async (id) => {
      events.push(`held:${id}`);
    },
    markFailed: async (id, reason) => {
      failed.push([id, reason]);
    },
    sendMessage: (input) => {
      events.push(`message:${input.threadId}`);
      messages.push(input);
      return opts.messageFails ? errAsync('message failed (500)') : okAsync(undefined);
    },
    leaveMessage: async (threadId, ownerId, messages) => {
      left.push([threadId, ownerId, messages]);
      return ok(undefined);
    },
    newId: () => 't-new',
    now: () => '2026-11-01T00:00:00.000Z',
  });
  return { launcher, line, left, inserted, prepared, messages, failed, events, recorded };
}

function expectOkCreate(result: { isOk(): boolean; isErr(): boolean } & object) {
  if (result.isErr()) throw new Error(`expected ok, got ${JSON.stringify(result)}`);
}

const payload = {
  projectId: 'p1',
  prompt: 'Fix the login bug',
  model: 'opus',
  provider: 'claude',
  permissionMode: 'autoEdit',
  mode: 'worktree',
  images: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'x' } }],
  sandbox: { connectionId: 'conn-1', sizeId: 'default' },
};

describe('sandbox thread creation', () => {
  test("a thread is marked as the web composer's unless the server's own work or an agent started it", async () => {
    const web = setup();
    expectOkCreate(await web.launcher.create('alice', payload));
    expect(web.inserted[0]!.source).toBe('web');

    const factory = setup();
    expectOkCreate(await factory.launcher.create('alice', { ...payload, source: 'factory' }));
    expect(factory.inserted[0]!.source).toBe('factory');

    const spawned = setup();
    expectOkCreate(await spawned.launcher.create('alice', payload, { parentThreadId: 't-parent' }));
    expect(spawned.inserted[0]).toMatchObject({
      source: 'agent-spawn',
      parentThreadId: 't-parent',
    });

    // The payload is a browser's: it cannot name a parent.
    const claimed = setup();
    await claimed.launcher.create('alice', { ...payload, parentThreadId: 't-parent' });
    expect(claimed.inserted[0]!.parentThreadId).toBeUndefined();

    const forged = setup();
    const refused = await forged.launcher.create('alice', { ...payload, source: 'agent-spawn' });
    expect(refused.isErr()).toBe(true);
  });

  test("without a connection it uses the caller's project sandbox (connection, size and variant)", async () => {
    const { launcher, prepared } = setup({
      projectSandbox: { connectionId: 'conn-instabox', sizeId: 'large', variant: 'android' },
    });
    const { sandbox: _sandbox, ...rest } = payload;
    expectOkCreate(await launcher.create('alice', rest));
    expect(prepared[0]).toMatchObject({
      connectionId: 'conn-instabox',
      sizeId: 'large',
      variant: 'android',
    });

    const sized = setup({
      projectSandbox: { connectionId: 'conn-instabox', sizeId: 'large', variant: 'android' },
    });
    expectOkCreate(await sized.launcher.create('alice', { ...rest, sandbox: { sizeId: 'small' } }));
    expect(sized.prepared[0]).toMatchObject({ connectionId: 'conn-instabox', sizeId: 'small' });
  });

  test('an explicit connection wins over the project sandbox', async () => {
    const { launcher, prepared } = setup({
      projectSandbox: { connectionId: 'conn-instabox', sizeId: 'large', variant: 'android' },
    });
    expectOkCreate(await launcher.create('alice', payload));
    expect(prepared[0]).toMatchObject({ connectionId: 'conn-1', sizeId: 'default' });
    expect(prepared[0]!.variant).toBeUndefined();
  });

  test('a caller whose role cannot steer the project gets a 403 and nothing is created', async () => {
    const { launcher, inserted, prepared } = setup({ project: { refused: 403 } });
    const result = await launcher.create('alice', payload);
    expect(result.isErr() && result.error).toMatchObject({ status: 403, code: 'forbidden' });
    expect(prepared).toEqual([]);
    expect(inserted).toEqual([]);
  });

  test('without a connection or a project sandbox nothing is created (409)', async () => {
    const { launcher, inserted, prepared } = setup();
    const { sandbox: _sandbox, ...rest } = payload;
    const result = await launcher.create('alice', rest);
    expect(result.isErr() && result.error).toMatchObject({
      status: 409,
      code: 'project-sandbox-not-configured',
    });
    expect(prepared).toEqual([]);
    expect(inserted).toEqual([]);
  });

  test('creates a local setting_up thread, provisions, then sends the prompt to the sandbox', async () => {
    const { launcher, inserted, prepared, messages, failed, events } = setup();
    const result = await launcher.create('alice', payload);
    expect(result.isOk()).toBe(true);
    expect(result._unsafeUnwrap().thread).toEqual({ id: 't-new', status: 'setting_up' });

    expect(prepared).toEqual([
      {
        userId: 'alice',
        threadId: 't-new',
        projectId: 'p1',
        projectPath: '/home/alice/app',
        connectionId: 'conn-1',
        sizeId: 'default',
        repoUrl: undefined,
      },
    ]);
    // Worktree mode is ignored: the sandbox already isolates the thread.
    expect(inserted[0]).toMatchObject({
      id: 't-new',
      userId: 'alice',
      mode: 'local',
      runtime: 'sandbox',
      status: 'setting_up',
      stage: 'in_progress',
      title: 'Fix the login bug',
      initialPrompt: 'Fix the login bug',
    });

    await result._unsafeUnwrap().started;
    expect(messages).toEqual([
      {
        userId: 'alice',
        threadId: 't-new',
        body: {
          content: 'Fix the login bug',
          provider: 'claude',
          model: 'opus',
          permissionMode: 'autoEdit',
          images: payload.images,
          // The runner reuses the message the server saved instead of saving it again.
          savedMessageId: 'm-first',
        },
      },
    ]);
    expect(failed).toEqual([]);
    // The agent can only start from `pending`: the thread leaves setting_up first.
    expect(events).toEqual(['first-message:t-new', 'ready:t-new', 'message:t-new']);
  });

  test('uses a client-chosen id instead of minting one', async () => {
    const { launcher, inserted, prepared } = setup();
    const id = 'V1StGXR8_Z5jdHi6B-myT';
    const result = await launcher.create('alice', { ...payload, id });
    expectOkCreate(result);
    expect(prepared[0]).toMatchObject({ threadId: id });
    expect(inserted[0]).toMatchObject({ id });
  });

  test('records the chosen base branch on the thread and checks it out in the sandbox', async () => {
    const { launcher, inserted, prepared } = setup();
    expectOkCreate(await launcher.create('alice', { ...payload, baseBranch: 'feature/login' }));
    // On the row from the start, so the first message already shows the branch.
    expect(inserted[0]).toMatchObject({ baseBranch: 'feature/login' });
    expect(prepared[0]).toMatchObject({ branch: 'feature/login' });
  });

  test('saves the first message with the thread, before the sandbox is up', async () => {
    const { launcher, recorded } = setup({
      provisionError: { kind: 'checkout', message: 'clone failed' },
    });
    await (await launcher.create('alice', payload))._unsafeUnwrap().started;
    // The sandbox never came up, yet the prompt (and its images) is a message.
    expect(recorded).toEqual([
      {
        userId: 'alice',
        threadId: 't-new',
        content: 'Fix the login bug',
        timestamp: '2026-11-01T00:00:00.000Z',
        images: payload.images,
        model: 'opus',
        permissionMode: 'autoEdit',
        effort: undefined,
      },
    ]);
  });

  test('without a saved first message the runner saves it as before', async () => {
    const { launcher, messages } = setup({ hasMessages: true });
    await (await launcher.create('alice', payload))._unsafeUnwrap().started;
    expect(messages[0].body.savedMessageId).toBeUndefined();
  });

  test('a refused launch creates nothing', async () => {
    const { launcher, inserted } = setup({
      refusal: { code: 'repo-url-unknown', message: 'no repo' },
    });
    const result = await launcher.create('alice', payload);
    expect(result._unsafeUnwrapErr()).toEqual({
      status: 409,
      code: 'repo-url-unknown',
      message: 'no repo',
    });
    expect(inserted).toEqual([]);
  });

  test("another user's project is not found", async () => {
    const { launcher, prepared, inserted } = setup();
    const result = await launcher.create('mallory', payload);
    expect(result._unsafeUnwrapErr().status).toBe(404);
    expect(prepared).toEqual([]);
    expect(inserted).toEqual([]);
  });

  test('rejects a provider the sandbox has no credential for', async () => {
    const { launcher, prepared } = setup();
    const result = await launcher.create('alice', { ...payload, provider: 'codex' });
    expect(result._unsafeUnwrapErr()).toMatchObject({ status: 400, code: 'invalid' });
    expect(result._unsafeUnwrapErr().message).toContain('Claude');
    expect(prepared).toEqual([]);
  });

  test('rejects a payload without a connection or a prompt', async () => {
    const { launcher } = setup();
    expect((await launcher.create('alice', { ...payload, sandbox: undefined })).isErr()).toBe(true);
    expect((await launcher.create('alice', { ...payload, prompt: '' })).isErr()).toBe(true);
  });

  test('a provisioning failure marks the thread failed and sends nothing', async () => {
    const { launcher, messages, failed, events } = setup({
      provisionError: { kind: 'checkout', message: 'clone failed' },
    });
    await (await launcher.create('alice', payload))._unsafeUnwrap().started;
    expect(messages).toEqual([]);
    expect(events).toEqual(['first-message:t-new']);
    expect(failed).toEqual([
      [
        't-new',
        {
          phase: 'setup',
          kind: 'checkout',
          message: 'clone failed',
          hint: expect.stringContaining('could not be cloned'),
        },
      ],
    ]);
  });

  test('a request that lost to another one leaves its message there and fails nothing', async () => {
    const { launcher, failed, left } = setup({
      enqueueError: { kind: 'already-provisioned', message: 'another request started one' },
    });
    await (await launcher.create('alice', payload))._unsafeUnwrap().started;
    expect(failed).toEqual([]);
    expect(left).toEqual([
      ['t-new', 'alice', { message: expect.objectContaining({ content: 'Fix the login bug' }) }],
    ]);
  });

  test('a request that could not be recorded marks the thread failed', async () => {
    const { launcher, failed, left } = setup({
      enqueueError: { kind: 'storage', message: 'disk full' },
    });
    await (await launcher.create('alice', payload))._unsafeUnwrap().started;
    expect(failed).toEqual([['t-new', expect.objectContaining({ kind: 'storage' })]]);
    expect(left).toEqual([]);
  });

  test('a rejected first message marks the thread failed', async () => {
    const { launcher, failed } = setup({ messageFails: true });
    await (await launcher.create('alice', payload))._unsafeUnwrap().started;
    expect(failed).toEqual([
      [
        't-new',
        { phase: 'start', message: 'The agent could not be started: message failed (500)' },
      ],
    ]);
  });
});

describe('a sandbox whose agent is held', () => {
  const held = { ...payload, source: 'automation', readOnly: true, holdAgent: true };

  test('is prepared without a message, and its thread then waits for the first one', async () => {
    const { launcher, inserted, recorded, messages, events } = setup();
    expectOkCreate(await launcher.create('alice', held));
    expect(inserted[0]).toMatchObject({
      source: 'automation',
      readOnly: 1,
      status: 'setting_up',
      initialPrompt: held.prompt,
    });
    expect(recorded).toEqual([]);
    expect(messages).toEqual([]);
    expect(events).toEqual(['held:t-new']);
  });

  test('a message that came before its machine was up starts the agent', async () => {
    const { launcher, messages, events } = setup();
    const request = {
      userId: 'alice',
      threadId: 't-new',
      projectId: 'p1',
      projectPath: '/app',
      connectionId: 'conn-1',
    };
    await launcher.starter.deliver(
      queueEntry(request, { held: true, message: { content: 'start' } }),
    );
    expect(messages.map(({ body }) => body.content)).toEqual(['start']);
    expect(events).not.toContain('held:t-new');
  });

  test('a line it cannot join fails the thread', async () => {
    const { launcher, failed } = setup({
      thread: { projectId: 'p1', runtime: 'sandbox', status: 'setting_up' },
    });
    const entry = queueEntry(
      {
        userId: 'alice',
        threadId: 't-failed',
        projectId: 'p1',
        projectPath: '/app',
        connectionId: 'conn-1',
      },
      { held: true },
    );
    await launcher.starter.fail(entry, 'setup', { kind: 'storage', message: 'no machine' });
    expect(failed.map(([id]) => id)).toEqual(['t-failed']);
  });
});

describe('retrying a sandbox thread whose setup failed', () => {
  const failedThread: RetryableSandboxThread = {
    projectId: 'p1',
    runtime: 'sandbox',
    status: 'failed',
    sessionId: null,
    initialPrompt: 'Fix the login bug',
    createdAt: '2026-10-31T10:00:00.000Z',
  };
  const lastMachine = {
    connectionId: 'conn-1',
    sizeId: 'large',
    variant: 'android',
    repoUrl: 'https://github.com/acme/app.git',
  };

  test('provisions the same machine again and sends the initial prompt plus the new message', async () => {
    const { launcher, prepared, messages, failed, events, recorded } = setup({
      thread: failedThread,
      previousSandbox: lastMachine,
    });
    const result = await launcher.retry('alice', 't-failed', {
      content: 'try again please',
      model: 'opus',
    });
    expectOkCreate(result);
    await result._unsafeUnwrap().started;

    expect(prepared).toEqual([
      {
        userId: 'alice',
        threadId: 't-failed',
        projectId: 'p1',
        projectPath: '/home/alice/app',
        connectionId: 'conn-1',
        sizeId: 'large',
        variant: 'android',
        repoUrl: 'https://github.com/acme/app.git',
      },
    ]);
    // The agent sees both prompts, but only the new message is saved with it…
    expect(messages[0].body).toEqual({
      content: 'try again please',
      precedingPrompt: 'Fix the login bug',
      model: 'opus',
    });
    // …the initial prompt is its own message, dated when the thread was
    // created, so it reads before the failure card and the new message after.
    expect(recorded).toEqual([
      {
        userId: 'alice',
        threadId: 't-failed',
        content: 'Fix the login bug',
        timestamp: '2026-10-31T10:00:00.000Z',
      },
    ]);
    expect(failed).toEqual([]);
    expect(events).toEqual([
      'first-message:t-failed',
      'setting_up:t-failed',
      'ready:t-failed',
      'message:t-failed',
    ]);
  });

  test('a thread whose first message was saved at creation does not get it again', async () => {
    const { launcher, messages, recorded } = setup({
      thread: failedThread,
      previousSandbox: lastMachine,
      hasMessages: true,
    });
    await (await launcher.retry('alice', 't-failed', { content: 'hola' }))._unsafeUnwrap().started;
    expect(recorded).toEqual([]);
    expect(messages[0].body).toEqual({ content: 'hola', precedingPrompt: 'Fix the login bug' });
  });

  test("the agent also gets the initial prompt's images, which are not saved again", async () => {
    const image = {
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: 'AA==' },
    };
    const { launcher, messages } = setup({
      thread: failedThread,
      previousSandbox: lastMachine,
      hasMessages: true,
      firstImages: [image],
    });
    await (await launcher.retry('alice', 't-failed', { content: 'hola' }))._unsafeUnwrap().started;
    // `images` stays the new message's own (none here): the runner saves only those.
    expect(messages[0].body).toEqual({
      content: 'hola',
      precedingPrompt: 'Fix the login bug',
      precedingImages: [image],
    });
  });

  test('re-sending the initial prompt does not duplicate it', async () => {
    const { launcher, messages, recorded } = setup({
      thread: failedThread,
      previousSandbox: lastMachine,
    });
    await (
      await launcher.retry('alice', 't-failed', { content: 'Fix the login bug' })
    )._unsafeUnwrap().started;
    expect(messages[0].body).toEqual({ content: 'Fix the login bug' });
    expect(recorded).toEqual([]);
  });

  test("a retry checks out the thread's base branch again", async () => {
    const { launcher, prepared } = setup({
      thread: { ...failedThread, baseBranch: 'feature/login' },
      previousSandbox: lastMachine,
    });
    expectOkCreate(await launcher.retry('alice', 't-failed', { content: 'go' }));
    expect(prepared[0]).toMatchObject({ branch: 'feature/login' });
  });

  test('without a previous sandbox row it uses the project sandbox', async () => {
    const { launcher, prepared } = setup({
      thread: failedThread,
      projectSandbox: { connectionId: 'conn-instabox', sizeId: 'small', variant: 'android' },
    });
    expectOkCreate(await launcher.retry('alice', 't-failed', { content: 'go' }));
    expect(prepared[0]).toMatchObject({ connectionId: 'conn-instabox', sizeId: 'small' });
  });

  test('a failed retry marks the thread failed again', async () => {
    const { launcher, failed } = setup({
      thread: failedThread,
      previousSandbox: lastMachine,
      provisionError: { kind: 'sandbox', message: 'exec timed out', cause: 'unavailable' },
    });
    await (await launcher.retry('alice', 't-failed', { content: 'go' }))._unsafeUnwrap().started;
    expect(failed[0]?.[0]).toBe('t-failed');
  });

  test('refuses threads that are not a failed, never-started sandbox', async () => {
    for (const thread of [
      { ...failedThread, status: 'completed' },
      { ...failedThread, sessionId: 'sess-1' },
      { ...failedThread, runtime: 'local' },
    ]) {
      const { launcher, prepared, events } = setup({ thread, previousSandbox: lastMachine });
      const result = await launcher.retry('alice', 't-failed', { content: 'go' });
      expect(result._unsafeUnwrapErr()).toMatchObject({
        status: 409,
        code: 'sandbox-not-retryable',
      });
      expect(prepared).toEqual([]);
      expect(events).toEqual([]);
    }
  });

  test("another user's thread is not found", async () => {
    const { launcher, prepared } = setup({ thread: failedThread, previousSandbox: lastMachine });
    const result = await launcher.retry('mallory', 't-failed', { content: 'go' });
    expect(result._unsafeUnwrapErr().status).toBe(404);
    expect(prepared).toEqual([]);
  });

  test('a refused launch leaves the thread failed', async () => {
    const { launcher, events } = setup({
      thread: failedThread,
      previousSandbox: lastMachine,
      refusal: { code: 'repo-url-unknown', message: 'no repo' },
    });
    const result = await launcher.retry('alice', 't-failed', { content: 'go' });
    expect(result._unsafeUnwrapErr()).toMatchObject({ status: 409, code: 'repo-url-unknown' });
    expect(events).toEqual([]);
  });

  test('an empty message is rejected', async () => {
    const { launcher } = setup({ thread: failedThread, previousSandbox: lastMachine });
    const result = await launcher.retry('alice', 't-failed', { content: '' });
    expect(result._unsafeUnwrapErr()).toMatchObject({ status: 400, code: 'invalid' });
  });
});

describe('recovering a sandbox thread whose machine is gone', () => {
  const thread: RetryableSandboxThread = {
    projectId: 'p1',
    runtime: 'sandbox',
    status: 'completed',
    sessionId: 'sess-1',
    initialPrompt: 'Fix the login bug',
    baseBranch: 'main',
  };
  const lost = {
    connectionId: 'conn-1',
    sizeId: 'large',
    variant: 'android',
    repoUrl: 'https://github.com/acme/app.git',
    state: 'lost',
  };

  test('puts the copied work back in the same kind of machine and starts a new session', async () => {
    const { launcher, prepared, events, messages, recorded } = setup({
      thread,
      previousSandbox: lost,
    });
    const result = await launcher.recover('alice', 't-failed', { content: 'go on', model: 'opus' });
    await result._unsafeUnwrap().started;
    expect(prepared[0]).toMatchObject({
      restoreBackup: true,
      connectionId: 'conn-1',
      sizeId: 'large',
      variant: 'android',
      repoUrl: lost.repoUrl,
      branch: 'main',
    });
    // The message is saved before anything can fail, and the runner does not save it again.
    expect(events).toEqual([
      'saved:t-failed',
      'setting_up:t-failed',
      'ready-new-session:t-failed',
      'message:t-failed',
    ]);
    expect(recorded[0]).toMatchObject({ content: 'go on', model: 'opus' });
    expect(messages[0]!.body).toMatchObject({ content: 'go on', savedMessageId: 'm-saved' });
  });

  test('a recovery that fails can be tried again and never starts the agent', async () => {
    const { launcher, events, failed } = setup({
      thread: { ...thread, status: 'failed' },
      previousSandbox: { ...lost, state: 'failed' },
      provisionError: { kind: 'checkout', message: 'the copy is not readable' },
    });
    await (await launcher.recover('alice', 't-failed', { content: 'go' }))._unsafeUnwrap().started;
    expect(events).not.toContain('message:t-failed');
    expect(failed).toHaveLength(1);
  });

  test('never replaces a sandbox that still has its disk', async () => {
    for (const state of ['running', 'stopped', 'stopping', 'connecting']) {
      const { launcher, prepared } = setup({ thread, previousSandbox: { ...lost, state } });
      const result = await launcher.recover('alice', 't-failed', { content: 'go' });
      expect(result.isErr() && result.error.code).toBe('sandbox-not-lost');
      expect(prepared).toHaveLength(0);
    }
  });

  test("another user's thread is not found, and one that never ran is retried instead", async () => {
    const { launcher } = setup({ thread, previousSandbox: lost });
    const stranger = await launcher.recover('bob', 't-failed', { content: 'go' });
    expect(stranger.isErr() && stranger.error.status).toBe(404);

    const fresh = setup({ thread: { ...thread, sessionId: null }, previousSandbox: lost });
    const never = await fresh.launcher.recover('alice', 't-failed', { content: 'go' });
    expect(never.isErr() && never.error.code).toBe('sandbox-not-recoverable');
  });

  test('a thread waiting to rebuild its conversation is not a failed setup', async () => {
    const { launcher } = setup({
      thread: {
        ...thread,
        status: 'failed',
        sessionId: null,
        contextRecoveryReason: 'sandbox-lost',
      },
    });
    const result = await launcher.retry('alice', 't-failed', { content: 'go' });
    expect(result.isErr() && result.error.code).toBe('sandbox-not-retryable');
  });
});

describe('messages that wait for a machine', () => {
  const asleep = {
    connectionId: 'conn-1',
    sizeId: 'small',
    variant: 'base',
    repoUrl: 'https://github.com/acme/app.git',
  };
  const worked: RetryableSandboxThread = {
    projectId: 'p1',
    runtime: 'sandbox',
    status: 'setting_up',
    sessionId: 'session-1',
  };
  const waiting = (payload: SandboxQueueEntry['payload']): SandboxQueueEntry => ({
    ...queueEntry(
      {
        userId: 'alice',
        threadId: 't-failed',
        projectId: 'p1',
        projectPath: '/home/alice/app',
        connectionId: 'conn-1',
      },
      payload,
    ),
    kind: 'wake',
  });

  test("the owner's message is saved now and left with the sandbox", async () => {
    const { launcher, left, recorded } = setup({ thread: worked });
    const result = await launcher.leaveMessage('alice', 't-failed', { content: 'go on' });
    expect(result.isOk()).toBe(true);
    expect(recorded.map((m) => m.content)).toEqual(['go on']);
    expect(left).toEqual([
      ['t-failed', 'alice', { message: { content: 'go on', savedMessageId: 'm-saved' } }],
    ]);
  });

  test('a woken sandbox gets the saved message, then the ones its runner saves', async () => {
    const { launcher, messages, events } = setup({ thread: worked });
    await launcher.starter.deliver(
      waiting({ message: { content: 'mine' }, others: [{ content: 'from the factory' }] }),
    );
    expect(messages.map((m) => m.body.content)).toEqual(['mine', 'from the factory']);
    expect(events[0]).toBe('ready:t-failed');
  });

  test('a wake nobody wrote a message for changes nothing in the thread', async () => {
    const { launcher, events, failed } = setup({ thread: { ...worked, status: 'completed' } });
    await launcher.starter.deliver(waiting({}));
    await launcher.starter.fail(waiting({}), 'wake', { kind: 'storage', message: 'boom' });
    expect(events).toEqual([]);
    expect(failed).toEqual([]);
  });

  test('a thread whose request was lost with its message is told, not left setting up', async () => {
    const { launcher, failed } = setup({ thread: worked });
    const lost = { ...waiting({}), kind: 'create' as const };
    await launcher.starter.fail(lost, 'setup', { kind: 'storage', message: 'interrupted' });
    expect(failed).toHaveLength(1);
  });

  test('a message whose machine is gone opens a new one with the copied work', async () => {
    const { launcher, prepared, messages, events, line } = setup({
      thread: worked,
      previousSandbox: { ...asleep, state: 'lost' },
    });
    await launcher.starter.replace(waiting({ message: { content: 'go on' } }));
    expect(prepared[0]).toMatchObject({ connectionId: 'conn-1', restoreBackup: true });
    expect(line).toEqual([{ threadId: 't-failed', fromPerson: true }]);
    expect(events).toContain('ready-new-session:t-failed');
    expect(messages[0].body.content).toBe('go on');
  });
});

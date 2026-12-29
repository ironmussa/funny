import { describe, test, expect, beforeEach, vi, mock } from 'bun:test';
import { chmodSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { err, ok, okAsync } from 'neverthrow';

const mocks = (() => ({
  requireThread: vi.fn(),
  ensureThreadCwd: vi.fn(),
  getThread: vi.fn(),
  getThreadMessages: vi.fn(),
  getStatusSummary: vi.fn(),
  getDiffSummary: vi.fn(),
  getSingleFileDiff: vi.fn(),
  resolveRepoRelativePath: vi.fn(),
}))();

mock.module('../../utils/route-helpers.js', () => ({
  requireThread: mocks.requireThread,
  ensureThreadCwd: mocks.ensureThreadCwd,
}));
mock.module('../../services/thread-manager.js', () => ({
  getThread: mocks.getThread,
  getThreadMessages: mocks.getThreadMessages,
}));
mock.module('@funny/core/git', () => ({
  deriveGitSyncState: () => 'dirty',
  getStatusSummary: mocks.getStatusSummary,
  getDiffSummary: mocks.getDiffSummary,
  getSingleFileDiff: mocks.getSingleFileDiff,
  resolveRepoRelativePath: mocks.resolveRepoRelativePath,
}));
mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { parseThreadRef, threadToolDefinitions } from '../../services/agent-thread-tools.js';
import { startTurnChain } from '../../services/thread-message-chain.js';
import { threadReadsRoot } from '../../services/thread-snapshot.js';

const USER = 'owner-1';
const THREAD = {
  id: 'other-thread',
  userId: USER,
  title: 'Fix\nthe graph',
  status: 'completed',
  projectId: 'p1',
  mode: 'worktree',
  branch: 'feat/x',
  baseBranch: 'master',
};

function tool(name: string) {
  const t = threadToolDefinitions({ threadId: 'current', userId: USER }).find(
    (x) => x.name === name,
  );
  if (!t) throw new Error(`${name} not registered`);
  return async (args: Record<string, unknown>) => {
    const result = await t.run(args, undefined);
    const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    return { isError: !!result.isError, text };
  };
}

beforeEach(() => {
  for (const fn of Object.values(mocks)) fn.mockReset();
  mocks.requireThread.mockResolvedValue(ok(THREAD));
  mocks.ensureThreadCwd.mockResolvedValue(ok('/work/x'));
});

describe('parseThreadRef', () => {
  test('takes the id out of a funny link, or keeps a bare id', () => {
    expect(parseThreadRef('https://localhost:5173/projects/p/threads/abc-1?panel=review')).toBe(
      'abc-1',
    );
    expect(parseThreadRef('/scratch/s9')).toBe('s9');
    expect(parseThreadRef('  abc-2 ')).toBe('abc-2');
  });

  test("takes the id out of the grid's link, relative or full", () => {
    expect(parseThreadRef('/threads?thread=abc-3')).toBe('abc-3');
    expect(parseThreadRef('https://funny.example/threads?left=kanban&thread=abc-4#x')).toBe(
      'abc-4',
    );
  });
});

interface StoredMessage {
  id: string;
  role: string;
  content: string;
  timestamp: string;
  author?: string;
  toolCalls?: { name: string; input: string; output?: string }[];
}

const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();

/** Answers like the server's `getThreadMessages`: exclusive timestamp cursors, oldest first. */
function serveMessages(stored: StoredMessage[]) {
  mocks.getThreadMessages.mockImplementation(
    async (opts: { limit: number; cursor?: string; direction?: string }) => {
      const { limit, cursor, direction } = opts;
      if (direction === 'after') {
        const rest = stored.filter((m) => cursor === undefined || m.timestamp > cursor);
        const messages = rest.slice(0, limit);
        return {
          messages,
          hasMore: false,
          hasMoreAfter: rest.length > limit,
          total: stored.length,
        };
      }
      const rest = stored.filter((m) => cursor === undefined || m.timestamp < cursor);
      return { messages: rest.slice(-limit), hasMore: rest.length > limit, total: stored.length };
    },
  );
}

const readFile = (name: string) =>
  readFileSync(join(threadReadsRoot(), USER, THREAD.id, name), 'utf8');

describe('funny_read_thread', () => {
  const read = (args: Record<string, unknown> = {}) =>
    tool('funny_read_thread')({ thread: 'other-thread', ...args });

  beforeEach(() => rmSync(threadReadsRoot(), { recursive: true, force: true }));

  test('checks ownership with the grant user, never one from the model', async () => {
    serveMessages([]);
    await read({ thread: '/threads/other-thread', userId: 'intruder' });
    expect(mocks.requireThread).toHaveBeenCalledWith('other-thread', USER);
    expect(existsSync(join(threadReadsRoot(), 'intruder'))).toBe(false);
  });

  test.each([{}, { limit: 5 }])(
    "another user's thread reads as not found, fetches and writes nothing (%p)",
    async (args) => {
      mocks.requireThread.mockResolvedValue(err({ type: 'FORBIDDEN', message: 'Access denied' }));
      const res = await read(args);
      expect(res.isError).toBe(true);
      expect(res.text).toBe('Thread other-thread was not found.');
      expect(mocks.getThreadMessages).not.toHaveBeenCalled();
      expect(existsSync(threadReadsRoot())).toBe(false);
    },
  );

  test('by default gives the request, the last answer and the paths of the files', async () => {
    serveMessages([
      {
        id: 'm1',
        role: 'user',
        content: '<referenced-files>\n<file path="a.ts" />\n</referenced-files>\n\nwhy is it slow?',
        timestamp: at(1),
      },
      {
        id: 'm2',
        role: 'assistant',
        content: 'Looking.',
        timestamp: at(2),
        toolCalls: [{ name: 'Bash', input: '{"command":"ls"}', output: 'a.ts' }],
      },
      {
        id: 'm3',
        role: 'assistant',
        content: '',
        timestamp: at(3),
        toolCalls: [
          { name: 'Read', input: '{"file_path":"a.ts"}' },
          { name: 'Bash', input: '{"command":"wc a.ts"}', output: '12' },
        ],
      },
      { id: 'm4', role: 'user', content: 'and now?', timestamp: at(4) },
      { id: 'm5', role: 'assistant', content: 'The loop is quadratic.', timestamp: at(5) },
      {
        id: 'm6',
        role: 'assistant',
        content: '',
        timestamp: at(6),
        toolCalls: [{ name: 'Edit', input: '{}' }],
      },
    ]);
    const { text, isError } = await read();
    expect(isError).toBe(false);
    expect(text).toContain('title: Fix the graph');
    expect(text).toContain('messages: 6, tool calls: 4');
    expect(text).toMatch(/snapshot taken: \d{4}-\d\d-\d\dT/);
    expect(text).toContain('original request:\nwhy is it slow?');
    expect(text).toContain("agent's last message:\nThe loop is quadratic.");
    expect(text).not.toContain('TRUNCATED');
    expect(text).not.toContain('INCOMPLETE');
    expect(text).toContain('grep');
    for (const name of ['messages.md', 'full.md']) {
      const path = join(threadReadsRoot(), USER, THREAD.id, name);
      expect(text).toContain(`${path} (${statSync(path).size} B)`);
    }

    const messages = readFile('messages.md');
    expect(messages).toContain(`=== [${at(1)}] user — msg m1\n`);
    expect(messages).toContain('Looking.\n\n(tools: 2 Bash, 1 Read)\n\n=== ');
    expect(messages.endsWith('(tools: 1 Edit)\n\n')).toBe(true);
    expect(messages).not.toContain('wc a.ts');
    expect(readFile('full.md')).toContain(
      '--- tool Bash\ninput: {"command":"wc a.ts"}\noutput:\n12',
    );
  });

  test('stays within 2 KB on a long thread and says what it cut', async () => {
    mocks.requireThread.mockResolvedValue(ok({ ...THREAD, title: 'título '.repeat(500) }));
    const long = 'conclusión ñandú 日本 '.repeat(400);
    serveMessages([
      { id: 'm1', role: 'user', content: long, timestamp: at(1) },
      { id: 'm2', role: 'assistant', content: `${long}THE END`, timestamp: at(2) },
    ]);
    const { text } = await read();
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(2048);
    expect(text).toContain('original request (TRUNCATED, first ');
    expect(text).toContain("agent's last message (TRUNCATED, first ");
    expect(text).not.toContain('\uFFFD');
    expect(readFile('messages.md')).toContain('THE END');
  });

  test('the files hold every message, also those written in the same instant', async () => {
    // Pages of 50: messages 40 to 59 share a timestamp across the first one's end.
    const stored = Array.from({ length: 180 }, (_, i) => ({
      id: `m${i}`,
      role: i === 0 ? 'user' : 'assistant',
      content: `text ${i}.`,
      timestamp: at(i >= 40 && i < 60 ? 40 : i),
    }));
    serveMessages(stored);
    const { text } = await read();
    expect(text).toContain('messages: 180, ');
    const ids = [...readFile('messages.md').matchAll(/^=== .* msg (m\d+)$/gm)].map((m) => m[1]);
    expect(ids).toEqual(stored.map((m) => m.id));
  });

  test('says so when messages are missing, and still ends', async () => {
    serveMessages(
      Array.from({ length: 120 }, (_, i) => ({
        id: `m${i}`,
        role: 'assistant',
        content: 'x',
        timestamp: at(1),
      })),
    );
    expect((await read()).text).toContain('messages: 50 (INCOMPLETE: the thread has 120)');
  });

  test("the original request is the user's, not a prompt the runner wrote", async () => {
    serveMessages([
      {
        id: 'm1',
        role: 'user',
        content: 'continue',
        author: 'funny:auto-resume',
        timestamp: at(1),
      },
      { id: 'm2', role: 'user', content: 'real one', timestamp: at(2) },
    ]);
    const { text } = await read();
    expect(text).toContain('original request:\nreal one');
    expect(text).toContain("agent's last message: (none)");
  });

  test('writes the files again at each read, and leaves no draft', async () => {
    const stored = [{ id: 'm1', role: 'user', content: 'first', timestamp: at(1) }];
    serveMessages(stored);
    await read();
    serveMessages([{ ...stored[0], content: 'edited' }]);
    await Promise.all([read(), read()]);
    expect(readFile('messages.md')).toContain('edited');
    expect(readFile('messages.md')).not.toContain('first');
    const files = [...new Bun.Glob('**/*').scanSync({ cwd: threadReadsRoot() })];
    expect(files.map((f) => f.replaceAll('\\', '/')).sort()).toEqual([
      `${USER}/${THREAD.id}/full.md`,
      `${USER}/${THREAD.id}/messages.md`,
    ]);
  });

  test.skipIf(process.platform === 'win32')(
    'only the owner of the runner can read them',
    async () => {
      serveMessages([{ id: 'm1', role: 'user', content: 'x', timestamp: at(1) }]);
      await read();
      const mode = (path: string) => statSync(path).mode & 0o777;
      const dir = join(threadReadsRoot(), USER, THREAD.id);
      expect([mode(threadReadsRoot()), mode(dirname(dir)), mode(dir)]).toEqual([
        0o700, 0o700, 0o700,
      ]);
      // A file left open to others does not stay so.
      chmodSync(join(dir, 'full.md'), 0o644);
      await read();
      expect([mode(join(dir, 'messages.md')), mode(join(dir, 'full.md'))]).toEqual([0o600, 0o600]);
    },
  );

  test('answers with a page when the files cannot be written', async () => {
    writeFileSync(threadReadsRoot(), 'not a folder');
    serveMessages([{ id: 'm1', role: 'user', content: 'why?', timestamp: at(1) }]);
    const { text, isError } = await read();
    expect(isError).toBe(false);
    expect(text).toContain('could not be written');
    expect(text).toContain('user — msg m1\nwhy?');
    expect(text).not.toContain('messages.md');
  });

  test('with `limit` lists a page with its tool calls and the cursor, and writes no file', async () => {
    serveMessages([
      { id: 'm0', role: 'user', content: 'older', timestamp: at(0) },
      { id: 'm1', role: 'user', content: 'why?', timestamp: at(1) },
      {
        id: 'm2',
        role: 'assistant',
        content: '',
        timestamp: at(5),
        toolCalls: [{ name: 'Bash', input: '{"command":"ls"}' }],
      },
    ]);
    const res = await read({ limit: 2 });
    expect(mocks.getThreadMessages).toHaveBeenCalledWith({
      threadId: 'other-thread',
      limit: 2,
      cursor: undefined,
      direction: 'before',
    });
    expect(res.text).toContain('title: Fix the graph');
    expect(res.text).toContain('messages: 2 of 3');
    expect(res.text).toContain('↳ tool Bash {"command":"ls"}');
    expect(res.text).toContain(`before="${at(1)}"`);
    expect(existsSync(threadReadsRoot())).toBe(false);
  });

  test('pages of at most 20 KB reach every message, never splitting an instant', async () => {
    const stored = Array.from({ length: 40 }, (_, i) => ({
      id: `m${i}`,
      role: 'assistant',
      content: 'ñ'.repeat(900),
      // Written two at a time.
      timestamp: at(Math.floor(i / 2)),
    }));
    serveMessages(stored);
    const ids: string[] = [];
    let before: string | undefined;
    let pages = 0;
    do {
      const { text } = await read(before ? { before } : { limit: 100 });
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(20 * 1024);
      ids.unshift(...[...text.matchAll(/ msg (m\d+)$/gm)].map((m) => m[1]));
      before = /before="([^"]+)"/.exec(text)?.[1];
      pages++;
    } while (before && pages < 20);
    expect(pages).toBeGreaterThan(1);
    expect(ids).toEqual(stored.map((m) => m.id));
  });

  test('one message larger than a page is cut, not left out', async () => {
    const toolCalls = Array.from({ length: 200 }, () => ({ name: 'Bash', input: 'x'.repeat(300) }));
    serveMessages([{ id: 'm1', role: 'assistant', content: 'hi', timestamp: at(1), toolCalls }]);
    const { text } = await read({ limit: 1 });
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(20 * 1024);
    expect(text).toContain('msg m1\nhi');
    expect(text).toContain('[message cut to fit the page]');
  });
});

describe('funny_thread_changes', () => {
  test('lists the git state and changed files of the thread checkout', async () => {
    mocks.getStatusSummary.mockReturnValue(
      okAsync({
        dirtyFileCount: 1,
        unpushedCommitCount: 2,
        unpulledCommitCount: 0,
        hasRemoteBranch: true,
        isMergedIntoBase: false,
        linesAdded: 3,
        linesDeleted: 1,
      }),
    );
    mocks.getDiffSummary.mockReturnValue(
      okAsync({
        files: [{ path: 'a.ts', status: 'modified', staged: false, additions: 3, deletions: 1 }],
        total: 1,
        truncated: false,
      }),
    );
    const res = await tool('funny_thread_changes')({ thread: 'other-thread' });
    expect(mocks.ensureThreadCwd).toHaveBeenCalledWith(THREAD, USER);
    expect(mocks.getStatusSummary).toHaveBeenCalledWith('/work/x', 'master');
    expect(res.text).toContain('unpushed commits: 2');
    expect(res.text).toContain('modified  a.ts (+3 −1)');
  });

  test('refuses a path outside the checkout before git reads it', async () => {
    mocks.resolveRepoRelativePath.mockReturnValue(err(new Error('outside')));
    const res = await tool('funny_thread_changes')({ thread: 'other-thread', path: '../../etc' });
    expect(res.isError).toBe(true);
    expect(mocks.getSingleFileDiff).not.toHaveBeenCalled();
  });

  test('shows one file diff', async () => {
    mocks.resolveRepoRelativePath.mockReturnValue(ok('a.ts'));
    mocks.getSingleFileDiff.mockReturnValue(okAsync('@@ -1 +1 @@\n-a\n+b'));
    const res = await tool('funny_thread_changes')({ thread: 'other-thread', path: 'a.ts' });
    expect(mocks.getSingleFileDiff).toHaveBeenCalledWith('/work/x', 'a.ts', false);
    expect(res.text).toContain('+b');
  });

  test('a scratch thread has no git changes', async () => {
    mocks.requireThread.mockResolvedValue(ok({ ...THREAD, isScratch: true, projectId: null }));
    const res = await tool('funny_thread_changes')({ thread: 'other-thread' });
    expect(res.isError).toBe(true);
    expect(mocks.ensureThreadCwd).not.toHaveBeenCalled();
  });
});

describe('funny_send_to_thread', () => {
  function sendTool(answer: unknown) {
    const request = vi.fn(async (_type: string, _data: unknown) => answer);
    const t = threadToolDefinitions({ threadId: 'current', userId: USER }, request).find(
      (x) => x.name === 'funny_send_to_thread',
    );
    if (!t) throw new Error('funny_send_to_thread not registered');
    const run = async (args: Record<string, unknown>) => {
      const result = await t.run(args, undefined);
      const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
      return { isError: !!result.isError, text };
    };
    return { run, request };
  }

  test('sends as this thread, with the running turn’s depth + 1, never values from the model', async () => {
    startTurnChain('current', null);
    const { run, request } = sendTool({ id: 'm1', state: 'held', toThreadId: 'b' });
    const result = await run({
      thread: 'https://x/threads/b',
      message: 'fix it',
      threadId: 'spoofed',
      chainDepth: 0,
    });
    expect(request).toHaveBeenCalledWith('data:send_to_thread', {
      threadId: 'current',
      target: 'https://x/threads/b',
      content: 'fix it',
      chainDepth: 1,
    });
    expect(result).toEqual({
      isError: false,
      text: expect.stringContaining('held in thread b until your owner sends or discards it'),
    });
  });

  test('a turn a thread message started sends one deeper', async () => {
    startTurnChain('current', { id: 'm0', fromThreadId: 'a', fromTitle: 'A', chainDepth: 2 });
    const { run, request } = sendTool({ id: 'm1', state: 'delivering', toThreadId: 'b' });
    const result = await run({ thread: 'b', message: 'and this' });
    expect(request.mock.calls[0]).toEqual([
      'data:send_to_thread',
      expect.objectContaining({ chainDepth: 3 }),
    ]);
    expect(result.text).toContain('sent to thread b');
    startTurnChain('current', null);
  });

  test('a refusal is returned as the server worded it', async () => {
    const { run } = sendTool({ error: 'refused', message: 'That thread is archived.' });
    expect(await run({ thread: 'b', message: 'x' })).toEqual({
      isError: true,
      text: 'That thread is archived.',
    });
  });

  test('a transport failure is a tool error', async () => {
    const t = threadToolDefinitions({ threadId: 'current', userId: USER }, async () => {
      throw new Error('offline');
    }).find((x) => x.name === 'funny_send_to_thread');
    if (!t) throw new Error('funny_send_to_thread not registered');
    const result = await t.run({ thread: 'b', message: 'x' }, undefined);
    expect(result.isError).toBe(true);
  });
});

describe('funny_thread_set_stage', () => {
  function stageTool(answer: unknown) {
    const request = vi.fn(async (_type: string, _data: unknown) => answer);
    const t = threadToolDefinitions({ threadId: 'current', userId: USER }, request).find(
      (x) => x.name === 'funny_thread_set_stage',
    );
    if (!t) throw new Error('funny_thread_set_stage not registered');
    const run = async (args: Record<string, unknown>) => {
      const result = await t.run(args, undefined);
      const text = result.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
      return { isError: !!result.isError, text };
    };
    return { run, request };
  }

  test('sends as this thread (from the grant), with the parsed target and the stage', async () => {
    const { run, request } = stageTool({
      threadId: 'b',
      title: 'Fix\nit',
      fromStage: 'backlog',
      toStage: 'review',
      changed: true,
    });
    const result = await run({
      thread: 'https://x/threads/b?tab=1',
      stage: 'review',
      threadId: 'spoofed',
    });
    expect(request).toHaveBeenCalledWith('data:set_thread_stage', {
      threadId: 'current',
      target: 'b',
      stage: 'review',
    });
    expect(result).toEqual({
      isError: false,
      text: 'Thread b "Fix it" moved from stage backlog to review.',
    });
  });

  test('a move to the current stage says nothing changed', async () => {
    const { run } = stageTool({
      threadId: 'b',
      title: '',
      fromStage: 'done',
      toStage: 'done',
      changed: false,
    });
    expect((await run({ thread: 'b', stage: 'done' })).text).toBe(
      'Thread b is already in stage done; nothing changed.',
    );
  });

  test.each(['shipped', 'archived'])(
    'refuses stage %s without asking the server',
    async (stage) => {
      const { run, request } = stageTool({});
      const result = await run({ thread: 'b', stage });
      expect(result.isError).toBe(true);
      expect(result.text).toContain('Use one of: backlog, planning, in_progress, review, done.');
      expect(request).not.toHaveBeenCalled();
    },
  );

  test('a refusal is returned as the server worded it', async () => {
    const { run } = stageTool({ error: 'not-found', message: 'Thread b was not found.' });
    expect(await run({ thread: 'b', stage: 'done' })).toEqual({
      isError: true,
      text: 'Thread b was not found.',
    });
  });

  test('a transport failure is a short tool error', async () => {
    const t = threadToolDefinitions({ threadId: 'current', userId: USER }, async () => {
      throw new Error('offline');
    }).find((x) => x.name === 'funny_thread_set_stage');
    if (!t) throw new Error('funny_thread_set_stage not registered');
    const result = await t.run({ thread: 'b', stage: 'done' }, undefined);
    expect(result).toEqual({
      content: [{ type: 'text', text: 'Could not move the thread.' }],
      isError: true,
    });
  });
});

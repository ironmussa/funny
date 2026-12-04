import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { z } from 'zod';

import {
  CodexAppServer,
  codexReviewTarget,
  type CodexRequestHandler,
} from '../agents/codex-app-server.js';

let directory: string;
let binary: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'funny-app-server-'));
  binary = join(directory, 'fixture.mjs');
  await writeFile(
    binary,
    `#!/usr/bin/env node
import { createInterface } from 'node:readline';
const send = (message) => console.log(JSON.stringify(message));
createInterface({ input: process.stdin }).on('line', (line) => {
  const request = JSON.parse(line);
  const { id, method, params } = request;
  if (method === 'initialize') return send({ id, result: {} });
  if (method === 'initialized') return;
  if (method === 'rpc-error') return send({ id, error: { code: -1, message: 'Rejected request' } });
  if (method === 'malformed') return console.log('{invalid');
  if (method === 'exit') return process.exit(1);
  if (method === 'wait') return;
  if (method === 'approval') return send({ id: 'approval', method: 'item/commandExecution/requestApproval', params: {} });
  if (id === 'approval') return send({ id: 1, result: request.error ?? request.result });
  const event = (method, body) => send({ method, params: { threadId: params.threadId, ...body } });
  // Ignore a completion from another thread, even when it precedes our own.
  send({ method: 'turn/completed', params: { threadId: 'other', turn: { status: 'failed' } } });
  event('item/completed', { item: { type: 'agentMessage', text: 'Review findings' } });
  event('turn/completed', { turn: { status: method === 'failed' ? 'failed' : 'completed', error: method === 'failed' ? { message: 'Turn failed' } : null } });
  // Completion may arrive before the response that acknowledges the request.
  send({ id, result: {} });
});
`,
  );
});

afterAll(async () => {
  // Windows keeps the directory busy until the last fixture server has exited;
  // a temporary directory left behind is not a test failure.
  await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(
    () => {},
  );
});

async function withServer(
  run: (server: CodexAppServer, abort: AbortController) => Promise<void>,
  onRequest?: CodexRequestHandler,
) {
  const abort = new AbortController();
  // The fixture runs through this test's own runtime, on every platform.
  const server = new CodexAppServer({
    cwd: directory,
    env: process.env,
    signal: abort.signal,
    executable: { path: process.execPath, args: [binary] },
    onRequest,
  });
  try {
    await server.initialize();
    await run(server, abort);
  } finally {
    server.close();
  }
}

describe('Codex App Server', () => {
  test('captures completion before acknowledgement and ignores unrelated threads', async () => {
    await withServer(async (server) => {
      await expect(server.runTurn('review/start', { threadId: 'session' })).resolves.toBe(
        'Review findings',
      );
    });
  });

  test.each([
    ['failed', 'Turn failed'],
    ['rpc-error', 'Rejected request'],
    ['malformed', 'Invalid Codex App Server response'],
    ['exit', 'Codex App Server exited'],
  ])('rejects %s without waiting for the operation timeout', async (method, message) => {
    await withServer(async (server) => {
      await expect(server.runTurn(method, { threadId: 'session' })).rejects.toThrow(message);
    });
  });

  test('aborts a pending operation and rejects subsequent requests', async () => {
    await withServer(async (server, abort) => {
      // bun's expect(promise).rejects waits for the promise on the spot, so
      // settle it first and assert afterwards.
      const turn = server.runTurn('wait', { threadId: 'session' });
      abort.abort();
      await expect(turn).rejects.toThrow('cancelled');
      await expect(server.request('wait', {}, z.unknown())).rejects.toThrow('cancelled');
    });
  });

  test('rejects pending operations when explicitly closed', async () => {
    await withServer(async (server) => {
      const turn = server.runTurn('wait', { threadId: 'session' });
      server.close();
      await expect(turn).rejects.toThrow('connection closed');
    });
  });

  test('parses the result with the caller schema and rejects one that does not match', async () => {
    await withServer(async (server) => {
      await expect(server.request('initialize', {}, z.object({}))).resolves.toEqual({});
      await expect(
        server.request('initialize', {}, z.object({ id: z.string() })),
      ).rejects.toBeInstanceOf(z.ZodError);
    });
  });

  test('returns an explicit error for interactive approval requests', async () => {
    await withServer(async (server) => {
      await expect(
        server.request('approval', {}, z.object({ code: z.number() }).passthrough()),
      ).resolves.toMatchObject({ code: -32601 });
    });
  });

  test('answers a server request with the handler result', async () => {
    const seen: string[] = [];
    await withServer(
      async (server) => {
        await expect(server.request('approval', {}, z.unknown())).resolves.toEqual({
          decision: 'accept',
        });
      },
      async (request) => {
        seen.push(request.method);
        return { decision: 'accept' };
      },
    );
    expect(seen).toEqual(['item/commandExecution/requestApproval']);
  });

  test('replies with an error when the handler fails', async () => {
    await withServer(
      async (server) => {
        await expect(
          server.request('approval', {}, z.object({ message: z.string() }).passthrough()),
        ).resolves.toMatchObject({ message: 'not now' });
      },
      () => Promise.reject(new Error('not now')),
    );
  });
});

test('review targets support working changes, branches, commits and instructions', () => {
  expect(codexReviewTarget('')).toEqual({ type: 'uncommittedChanges' });
  expect(codexReviewTarget('--base develop')).toEqual({ type: 'baseBranch', branch: 'develop' });
  expect(codexReviewTarget('--commit abc')).toEqual({ type: 'commit', sha: 'abc', title: null });
  expect(codexReviewTarget('Check security')).toEqual({
    type: 'custom',
    instructions: 'Check security',
  });
  expect(() => codexReviewTarget('--base')).toThrow('Usage: /review');
});

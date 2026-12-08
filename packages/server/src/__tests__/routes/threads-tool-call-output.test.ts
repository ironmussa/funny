/**
 * Tool-call output truncation over tRPC: thread detail and message pages hold
 * long outputs as a head and a tail, and `threads.toolCallOutput` reads one
 * whole, only for a caller who may view the thread, and only for a call of
 * that thread.
 */
import { mockCoreGitRepoChecks } from '../helpers/module-mocks.js';

process.env.RUNNER_AUTH_SECRET = 'test-secret';

mockCoreGitRepoChecks();

import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';

import {
  TOOL_OUTPUT_HEAD_CHARS,
  TOOL_OUTPUT_TAIL_CHARS,
  TOOL_OUTPUT_TRUNCATE_THRESHOLD,
} from '@funny/shared/tool-output';
import { sql } from 'drizzle-orm';

import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { seedMessage, seedProject, seedThread, seedToolCall } from '../helpers/test-db.js';

const headersFor = (userId: string) => ({
  'X-Test-User-Id': userId,
  'Content-Type': 'application/json',
});

const LONG_OUTPUT = `HEAD${'x'.repeat(TOOL_OUTPUT_TRUNCATE_THRESHOLD + 30_000)}TAIL`;

describe('tool-call output truncation (tRPC)', () => {
  let t: TestApp;

  const query = async (userId: string, path: string, input: unknown) => {
    const qs = `?input=${encodeURIComponent(JSON.stringify(input))}`;
    const res = await t.app.request(`/api/trpc/threads.${path}${qs}`, {
      headers: headersFor(userId),
    });
    return { status: res.status, body: await res.json() };
  };

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(() => {
    t.cleanup();
    t.db.run(sql`DELETE FROM thread_shares`);
    t.db.run(sql`DELETE FROM resource_grants`);
    seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/tmp/p1' });
    seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
    seedMessage(t.db, { id: 'm1', threadId: 't1', role: 'assistant', content: 'reading' });
    seedToolCall(t.db, { id: 'tc1', messageId: 'm1', name: 'Read', output: LONG_OUTPUT });
    seedToolCall(t.db, { id: 'tc-short', messageId: 'm1', name: 'Bash', output: 'ok' });
    seedThread(t.db, { id: 't2', projectId: 'p1', userId: 'user-2' });
    seedMessage(t.db, { id: 'm2', threadId: 't2', role: 'assistant', content: 'other' });
    seedToolCall(t.db, { id: 'tc-other', messageId: 'm2', name: 'Read', output: 'secret' });
  });

  test('thread detail holds a long output as head and tail, a short one whole', async () => {
    const res = await query('user-1', 'get', { id: 't1' });
    expect(res.status).toBe(200);
    const calls = res.body.result.data.messages[0].toolCalls;
    const long = calls.find((tc: any) => tc.id === 'tc1');
    expect(long.output).toBe(LONG_OUTPUT.slice(0, TOOL_OUTPUT_HEAD_CHARS));
    expect(long.outputTail).toBe(LONG_OUTPUT.slice(-TOOL_OUTPUT_TAIL_CHARS));
    expect(long.outputTruncated).toBe(true);
    expect(long.outputLength).toBe(LONG_OUTPUT.length);

    const short = calls.find((tc: any) => tc.id === 'tc-short');
    expect(short.output).toBe('ok');
    expect(short).not.toHaveProperty('outputTruncated');
    expect(short).not.toHaveProperty('outputTail');
  });

  test('message pages truncate too', async () => {
    const res = await query('user-1', 'messages', { id: 't1', limit: 10 });
    expect(res.status).toBe(200);
    const long = res.body.result.data.messages[0].toolCalls.find((tc: any) => tc.id === 'tc1');
    expect(long.outputTruncated).toBe(true);
    expect(long.output).toHaveLength(TOOL_OUTPUT_HEAD_CHARS);
  });

  test('toolCallOutput reads the whole output for the owner', async () => {
    const res = await query('user-1', 'toolCallOutput', { id: 't1', toolCallId: 'tc1' });
    expect(res.status).toBe(200);
    expect(res.body.result.data).toEqual({ toolCallId: 'tc1', output: LONG_OUTPUT });
  });

  test('a view sharee can read it', async () => {
    const { repos } = await import('../../db/repos.js');
    await repos.threadShares().createShare({
      threadId: 't1',
      sharedWithUserId: 'user-2',
      sharedByUserId: 'user-1',
      level: 'view',
    });
    const res = await query('user-2', 'toolCallOutput', { id: 't1', toolCallId: 'tc1' });
    expect(res.status).toBe(200);
    expect(res.body.result.data.output).toBe(LONG_OUTPUT);
  });

  test("another user's thread answers 404", async () => {
    const res = await query('user-2', 'toolCallOutput', { id: 't1', toolCallId: 'tc1' });
    expect(res.status).toBe(404);
    expect(res.body.error.message).toBe('Thread not found');
  });

  test('a tool call of another thread answers 404, even one the caller owns', async () => {
    // user-1 asks through their own thread for user-2's call.
    const foreign = await query('user-1', 'toolCallOutput', { id: 't1', toolCallId: 'tc-other' });
    expect(foreign.status).toBe(404);
    expect(foreign.body.error.message).toBe('Tool call not found');

    // user-2 asks through their own thread for user-1's call.
    const crossed = await query('user-2', 'toolCallOutput', { id: 't2', toolCallId: 'tc1' });
    expect(crossed.status).toBe(404);
    expect(JSON.stringify(crossed.body)).not.toContain('HEAD');
  });

  test('an unknown tool call answers 404', async () => {
    const res = await query('user-1', 'toolCallOutput', { id: 't1', toolCallId: 'nope' });
    expect(res.status).toBe(404);
  });
});

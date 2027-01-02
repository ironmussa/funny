import { beforeEach, expect, test } from 'bun:test';

import { asc, eq } from 'drizzle-orm';

import { db } from '../../../db/index.js';
import { autoMigrate } from '../../../db/migrate.js';
import * as schema from '../../../db/schema.js';
import { endTurn, lastTurn, startTurn } from '../../../services/model-router/turn-log.js';
import {
  installMemoryDatabase,
  seedMessage,
  seedProject,
  seedThread,
  seedToolCall,
} from '../../helpers/test-db.js';

const turn = {
  threadId: 't1',
  messageId: null,
  userId: 'u1',
  provider: 'codex',
  model: 'gpt-5.6-sol',
  level: 'mid' as const,
  reason: 'judged' as const,
  difficulty: 0.2,
  judgeModel: 'local-classifier',
  judgeVersion: 'rules-2',
  judgeLevel: 'light' as const,
  judgeMs: 7,
  previousLevel: 'mid' as const,
  costBefore: 1,
};

const rows = () =>
  db.select().from(schema.autoModelTurns).orderBy(asc(schema.autoModelTurns.startedAt));

/** A tool call of the agent, after the turn started. */
function call(id: string, name: string, output: string | null, timestamp?: string) {
  const at = timestamp ?? new Date(Date.now() + 1_000).toISOString();
  seedMessage(db, { id: `m-${id}`, threadId: 't1', role: 'assistant', timestamp: at });
  seedToolCall(db, { id, messageId: `m-${id}`, name, output });
}

beforeEach(async () => {
  await installMemoryDatabase();
  await autoMigrate();
  seedProject(db, { id: 'p1' });
  seedThread(db, { id: 't1', projectId: 'p1' });
});

test('a turn ends with what it cost, its tool calls and its last check', async () => {
  call('before', 'Bash', 'Exit code 1', '2020-01-01T00:00:00.000Z');
  await startTurn(turn);
  call('c1', 'mcp__funny__funny_run_checks', 'test FAILED (exit 1) in 2s');
  call('error', 'ProviderError', 'Error: overloaded');
  call('c2', 'Edit', '<tool_use_error>not found');
  await Bun.sleep(2);
  call('c3', 'mcp__funny__funny_run_checks', 'test PASSED (exit 0) in 2s', later(5));
  await db.update(schema.threads).set({ cost: 1.25 }).where(eq(schema.threads.id, 't1'));
  await endTurn('t1', 'completed');
  expect(await rows()).toMatchObject([
    {
      state: 'completed',
      level: 'mid',
      judgeModel: 'local-classifier',
      judgeVersion: 'rules-2',
      judgeLevel: 'light',
      judgeMs: 7,
      previousLevel: 'mid',
      cost: 0.25,
      toolCalls: 3,
      failedToolCalls: 1,
      checks: 'passed',
      endedAt: expect.any(String),
    },
  ]);
});

const later = (seconds: number) => new Date(Date.now() + seconds * 1_000).toISOString();

test('an ended turn stays as it ended, and only an end closes one', async () => {
  await startTurn(turn);
  await endTurn('t1', 'waiting');
  expect((await rows())[0]?.state).toBe('running');
  await endTurn('t1', 'stopped');
  await endTurn('t1', 'completed');
  expect((await rows())[0]).toMatchObject({ state: 'stopped', checks: null, toolCalls: 0 });
});

test('a new turn replaces the one still open, and is the last', async () => {
  await startTurn(turn);
  await Bun.sleep(2);
  await startTurn({ ...turn, level: 'frontier', provider: 'claude', model: 'opus-5.6' });
  expect((await rows()).map((row) => row.state)).toEqual(['replaced', 'running']);
  expect(await lastTurn('t1')).toMatchObject({ level: 'frontier', provider: 'claude' });
  expect(await lastTurn('other')).toBeUndefined();
});

test('a thread without routed turns ends without a record', async () => {
  await endTurn('t1', 'completed');
  expect(await rows()).toEqual([]);
});

test('the end of an earlier turn does not close the one that started after it', async () => {
  const before = new Date(Date.now() - 1_000).toISOString();
  await startTurn(turn);
  await endTurn('t1', 'failed', before);
  expect((await rows())[0]?.state).toBe('running');
  await endTurn('t1', 'completed');
  expect((await rows())[0]?.state).toBe('completed');
});

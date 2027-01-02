import { beforeEach, expect, test } from 'bun:test';

import { eq } from 'drizzle-orm';

import { db } from '../../../db/index.js';
import { autoMigrate } from '../../../db/migrate.js';
import * as schema from '../../../db/schema.js';
import {
  previousTier,
  recentToolCalls,
  recordRoutedModel,
  toRoutingMessages,
} from '../../../services/model-router/history.js';
import {
  installMemoryDatabase,
  seedMessage,
  seedProject,
  seedThread,
  seedToolCall,
} from '../../helpers/test-db.js';

const at = (second: number) => new Date(Date.UTC(2027, 0, 1, 0, 0, second)).toISOString();

/** A message of `t1` and the model it was sent with. */
async function message(id: string, second: number, model: string | null, role = 'user') {
  seedMessage(db, { id, threadId: 't1', role, timestamp: at(second) });
  await db.update(schema.messages).set({ model }).where(eq(schema.messages.id, id));
}

const modelOf = async (id: string) =>
  (await db.select().from(schema.messages).where(eq(schema.messages.id, id)))[0]?.model;

beforeEach(async () => {
  await installMemoryDatabase();
  await autoMigrate();
  seedProject(db, { id: 'p1' });
  seedThread(db, { id: 't1', projectId: 'p1' });
});

test('the previous tier is the one of the last message with a known model', async () => {
  expect(await previousTier('t1')).toBeUndefined();
  await message('m1', 1, 'haiku-5.5');
  await message('m2', 2, 'sonnet-5.6');
  // A steered message keeps `auto`, and so does the one being routed.
  await message('m3', 3, 'auto');
  expect(await previousTier('t1')).toBe('mid');
});

test('the chosen model goes on the newest user message, only when it asked for it', async () => {
  await message('m1', 1, 'auto');
  await message('m2', 2, 'auto');
  await message('m3', 3, null, 'assistant');
  expect(await recordRoutedModel('t1', 'sonnet-5.6')).toBe(true);
  expect([await modelOf('m1'), await modelOf('m2')]).toEqual(['auto', 'sonnet-5.6']);
  expect(await recordRoutedModel('t1', 'opus-5.6')).toBe(false);
  expect(await modelOf('m2')).toBe('sonnet-5.6');
});

test('the tool calls come oldest first, cut, without running ones and sub-agents’', async () => {
  await message('a1', 1, null, 'assistant');
  await message('a2', 2, null, 'assistant');
  seedToolCall(db, { id: 'old', messageId: 'a1', output: 'ok' });
  seedToolCall(db, { id: 'new', messageId: 'a2', output: 'x'.repeat(10_000) });
  seedToolCall(db, { id: 'running', messageId: 'a2', output: null });
  seedToolCall(db, { id: 'child', messageId: 'a2', output: 'ok' });
  await db
    .update(schema.toolCalls)
    .set({ parentToolCallId: 'new' })
    .where(eq(schema.toolCalls.id, 'child'));
  const calls = await recentToolCalls('t1');
  expect(calls.map((call) => call.id)).toEqual(['old', 'new']);
  expect(calls[1]?.output).toHaveLength(2_000);
});

test('a cut input and a failed output still make a valid conversation', () => {
  const messages = toRoutingMessages(
    [
      { id: 'c1', name: 'Write', input: '{"content":"cut', output: 'done' },
      { id: 'c2', name: 'Edit', input: null, output: '<tool_use_error>not found' },
    ],
    'go on with it',
  );
  expect(messages[0]?.content[0]).toMatchObject({ name: 'Write', arguments: {} });
  expect(messages[1]?.content[0]).toMatchObject({ is_error: false });
  expect(messages[3]?.content[0]).toMatchObject({ is_error: true });
  expect(messages.at(-1)).toEqual({
    role: 'user',
    content: [{ type: 'text', text: 'go on with it' }],
  });
});

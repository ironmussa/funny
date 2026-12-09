import { describe, test, expect, beforeEach } from 'bun:test';

import * as schema from '../../db/schema.sqlite.js';
import { createMessageRepository } from '../../repositories/message-repository.js';
import { createTestDb, seedMessage, seedProject, seedThread } from '../helpers/test-db.js';

let deps: ReturnType<typeof createTestDb>;
let repo: ReturnType<typeof createMessageRepository>;

function toolCall(id: string, messageId: string, parentToolCallId: string | null = null) {
  deps.db
    .insert(schema.toolCalls)
    .values({ id, messageId, name: id, input: '{}', output: `out-${id}`, parentToolCallId })
    .run();
}

interface CopiedRow {
  role: string;
  content: string;
  timestamp: string;
  toolCalls: Array<{ name: string; output: string | null; parent: string | null }>;
}

async function messagesOf(threadId: string): Promise<CopiedRow[]> {
  const { messages } = (await repo.getThreadWithMessages(threadId))!;
  return messages.map((m: any) => ({
    role: m.role,
    content: m.content,
    timestamp: m.timestamp,
    toolCalls: (m.toolCalls ?? []).map((tc: any) => ({
      name: tc.name,
      output: tc.output,
      parent: tc.parentToolCallId,
    })),
  }));
}

beforeEach(() => {
  deps = createTestDb();
  repo = createMessageRepository(deps);
  seedProject(deps.db);
  seedThread(deps.db, { id: 'src' });
  seedThread(deps.db, { id: 'fork' });
  seedMessage(deps.db, {
    id: 'u1',
    threadId: 'src',
    role: 'user',
    content: 'one',
    timestamp: '2026-01-01T00:00:01.000Z',
  });
  seedMessage(deps.db, {
    id: 'a1',
    threadId: 'src',
    role: 'assistant',
    content: 'answer one',
    timestamp: '2026-01-01T00:00:02.000Z',
  });
  seedMessage(deps.db, {
    id: 'a2',
    threadId: 'src',
    role: 'assistant',
    content: 'more',
    timestamp: '2026-01-01T00:00:03.000Z',
  });
  seedMessage(deps.db, {
    id: 'u2',
    threadId: 'src',
    role: 'user',
    content: 'two',
    timestamp: '2026-01-01T00:00:04.000Z',
  });
  seedMessage(deps.db, {
    id: 'a3',
    threadId: 'src',
    role: 'assistant',
    content: 'answer two',
    timestamp: '2026-01-01T00:00:05.000Z',
  });
  toolCall('agent', 'a1');
  toolCall('read', 'a2', 'agent');
  toolCall('later', 'a3');
});

describe('copyThreadPrefix', () => {
  test("copies the user message's turn, up to the next user message", async () => {
    const result = await repo.copyThreadPrefix({
      sourceThreadId: 'src',
      targetThreadId: 'fork',
      messageId: 'u1',
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.messages.map((m) => [m.sourceId, m.role])).toEqual([
        ['u1', 'user'],
        ['a1', 'assistant'],
        ['a2', 'assistant'],
      ]);
      expect(new Set(result.messages.map((m) => m.newId)).size).toBe(3);
      // The copies are searchable like any other message.
      const searchTexts = deps.db.select().from(schema.messageSearchText).all();
      expect(
        result.messages.map((m) => searchTexts.find((row) => row.messageId === m.newId)?.text),
      ).toEqual(['one', 'answer one', 'more']);
    }
    const copied = await messagesOf('fork');
    expect(copied).toEqual([
      { role: 'user', content: 'one', timestamp: '2026-01-01T00:00:01.000Z', toolCalls: [] },
      {
        role: 'assistant',
        content: 'answer one',
        timestamp: '2026-01-01T00:00:02.000Z',
        toolCalls: [{ name: 'agent', output: 'out-agent', parent: null }],
      },
      {
        role: 'assistant',
        content: 'more',
        timestamp: '2026-01-01T00:00:03.000Z',
        // The parent in another message is the fork's copy of it.
        toolCalls: [{ name: 'read', output: 'out-read', parent: expect.any(String) }],
      },
    ]);
    const forkToolCalls = deps.db.select().from(schema.toolCalls).all();
    const copiedAgent = forkToolCalls.find((tc) => tc.name === 'agent' && tc.id !== 'agent');
    const copiedRead = forkToolCalls.find((tc) => tc.name === 'read' && tc.id !== 'read');
    expect(copiedRead?.parentToolCallId).toBe(copiedAgent?.id);
    // The source is untouched.
    expect((await messagesOf('src')).length).toBe(5);
  });

  test('copies the message alone when the answer is left out', async () => {
    const result = await repo.copyThreadPrefix({
      sourceThreadId: 'src',
      targetThreadId: 'fork',
      messageId: 'u2',
      excludeResponse: true,
    });

    expect(result.ok).toBe(true);
    expect((await messagesOf('fork')).map((m) => m.content)).toEqual([
      'one',
      'answer one',
      'more',
      'two',
    ]);
  });

  test('copies to the end of the thread from its last user message', async () => {
    await repo.copyThreadPrefix({ sourceThreadId: 'src', targetThreadId: 'fork', messageId: 'u2' });

    expect((await messagesOf('fork')).length).toBe(5);
  });

  test('refuses a missing message or one that is not a user message, copying nothing', async () => {
    expect(
      await repo.copyThreadPrefix({
        sourceThreadId: 'src',
        targetThreadId: 'fork',
        messageId: 'nope',
      }),
    ).toEqual({ ok: false, error: 'message-not-found' });
    expect(
      await repo.copyThreadPrefix({
        sourceThreadId: 'src',
        targetThreadId: 'fork',
        messageId: 'a1',
      }),
    ).toEqual({ ok: false, error: 'not-user-message' });
    expect(await messagesOf('fork')).toEqual([]);
  });
});

describe('copyThreadPrefix — long threads', () => {
  test('copies a prefix longer than one page, with tied timestamps, and nothing after it', async () => {
    seedThread(deps.db, { id: 'long' });
    seedThread(deps.db, { id: 'long-fork' });
    const count = 450;
    for (let i = 0; i < count; i++) {
      seedMessage(deps.db, {
        id: `m${String(i).padStart(4, '0')}`,
        threadId: 'long',
        role: i === 0 || i === count - 10 ? 'user' : 'assistant',
        content: `c${i}`,
        // Pairs of messages share a timestamp.
        timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, 0, Math.floor(i / 2))).toISOString(),
      });
    }
    toolCall('parent', 'm0001');
    toolCall('child', 'm0300', 'parent');

    const result = await repo.copyThreadPrefix({
      sourceThreadId: 'long',
      targetThreadId: 'long-fork',
      messageId: 'm0000',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.messages).toHaveLength(count - 10);
    expect(new Set(result.messages.map((m) => m.sourceId)).size).toBe(count - 10);
    const forkCalls = deps.db.select().from(schema.toolCalls).all();
    const copiedParent = forkCalls.find((tc) => tc.name === 'parent' && tc.id !== 'parent');
    const copiedChild = forkCalls.find((tc) => tc.name === 'child' && tc.id !== 'child');
    // A parent copied in an earlier page still maps to its copy.
    expect(copiedChild?.parentToolCallId).toBe(copiedParent?.id);
  });
});

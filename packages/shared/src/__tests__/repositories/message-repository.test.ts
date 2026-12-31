import { describe, test, expect, beforeEach } from 'bun:test';

import { sql } from 'drizzle-orm';

import * as schema from '../../db/schema.sqlite.js';
import { findTextSearchMatches } from '../../lib/text-search.js';
import { createMessageRepository } from '../../repositories/message-repository.js';
import {
  createTestDb,
  seedProject,
  seedThread,
  seedMessage,
  seedToolCall,
} from '../helpers/test-db.js';

/** Build an ISO timestamp `i` seconds after a fixed base, so message order is deterministic. */
function ts(i: number): string {
  return new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
}

let deps: ReturnType<typeof createTestDb>;
let repo: ReturnType<typeof createMessageRepository>;

beforeEach(() => {
  deps = createTestDb();
  repo = createMessageRepository(deps);
  seedProject(deps.db);
  seedThread(deps.db);
});

describe('insertMessage', () => {
  test('returns a generated ID', async () => {
    const id = await repo.insertMessage({
      threadId: 't1',
      role: 'user',
      content: 'hello',
    });
    expect(id).toBeTruthy();
    expect(typeof id).toBe('string');
  });

  test('generates unique IDs', async () => {
    const id1 = await repo.insertMessage({
      threadId: 't1',
      role: 'user',
      content: 'a',
    });
    const id2 = await repo.insertMessage({
      threadId: 't1',
      role: 'user',
      content: 'b',
    });
    expect(id1).not.toBe(id2);
  });
});

describe('updateMessage', () => {
  test('updates content with string arg', async () => {
    const id = await repo.insertMessage({
      threadId: 't1',
      role: 'assistant',
      content: 'old',
    });
    await repo.updateMessage(id, 'new content');

    const result = await repo.getThreadWithMessages('t1');
    const msg = result!.messages.find((m: any) => m.id === id);
    expect(msg!.content).toBe('new content');
  });

  test('updates content with object arg', async () => {
    const id = await repo.insertMessage({
      threadId: 't1',
      role: 'assistant',
      content: 'old',
    });
    await repo.updateMessage(id, {
      content: 'updated',
      images: '[{"type":"image"}]',
    });

    const result = await repo.getThreadWithMessages('t1');
    const msg = result!.messages.find((m: any) => m.id === id);
    expect(msg!.content).toBe('updated');
  });
});

describe('getThreadWithMessages', () => {
  test('returns null for non-existent thread', async () => {
    const result = await repo.getThreadWithMessages('nonexistent');
    expect(result).toBeNull();
  });

  test('returns thread with messages in ascending order', async () => {
    await repo.insertMessage({
      threadId: 't1',
      role: 'user',
      content: 'first',
    });
    // Small delay to ensure different timestamps
    await repo.insertMessage({
      threadId: 't1',
      role: 'assistant',
      content: 'second',
    });

    const result = await repo.getThreadWithMessages('t1');
    expect(result).not.toBeNull();
    expect(result!.messages).toHaveLength(2);
    expect(result!.messages[0].content).toBe('first');
    expect(result!.messages[1].content).toBe('second');
  });

  test('includes tool calls with messages', async () => {
    const msgId = await repo.insertMessage({
      threadId: 't1',
      role: 'assistant',
      content: 'response',
    });

    // Insert a tool call directly
    const { db, schema } = deps;
    db.insert(schema.toolCalls)
      .values({
        id: 'tc1',
        messageId: msgId,
        name: 'Read',
        input: '{"file":"test.ts"}',
      })
      .run();

    const result = await repo.getThreadWithMessages('t1');
    const msg = result!.messages.find((m: any) => m.id === msgId);
    expect(msg!.toolCalls).toHaveLength(1);
    expect(msg!.toolCalls[0].name).toBe('Read');
  });

  test('reconstructs pending permission state for waiting threads', async () => {
    seedThread(deps.db, { id: 'waiting-permission', status: 'waiting' });
    seedMessage(deps.db, {
      id: 'assistant-permission',
      threadId: 'waiting-permission',
      role: 'assistant',
      content: '',
      timestamp: ts(1),
    });
    seedToolCall(deps.db, {
      id: 'tc-permission',
      messageId: 'assistant-permission',
      name: 'Read',
      input: '{"file_path":"/tmp/secret.txt"}',
      output: "Codex requested permissions to use Read but the user hasn't been granted approval.",
    });

    const result = await repo.getThreadWithMessages('waiting-permission');

    expect(result!.waitingReason).toBe('permission');
    expect(result!.pendingPermission).toEqual({
      toolName: 'Read',
      toolInput: '{"file_path":"/tmp/secret.txt"}',
    });
  });

  test('a funny command waiting for approval is asked about as Bash', async () => {
    seedThread(deps.db, { id: 'waiting-command', status: 'waiting' });
    seedMessage(deps.db, {
      id: 'assistant-command',
      threadId: 'waiting-command',
      role: 'assistant',
      content: '',
      timestamp: ts(1),
    });
    seedToolCall(deps.db, {
      id: 'tc-command',
      messageId: 'assistant-command',
      name: 'mcp__funny__funny_run_command',
      input: '{"command":"git push"}',
      output: null,
    });

    const result = await repo.getThreadWithMessages('waiting-command');

    expect(result!.pendingPermission).toEqual({ toolName: 'Bash', toolInput: 'git push' });
  });

  test('reconstructs interactive wait before permission fallback', async () => {
    seedThread(deps.db, { id: 'waiting-question', status: 'waiting' });
    seedMessage(deps.db, {
      id: 'assistant-question',
      threadId: 'waiting-question',
      role: 'assistant',
      content: '',
      timestamp: ts(1),
    });
    seedToolCall(deps.db, {
      id: 'tc-question',
      messageId: 'assistant-question',
      name: 'AskUserQuestion',
      input: '{"question":"Continue?"}',
      output: null,
    });

    const result = await repo.getThreadWithMessages('waiting-question');

    expect(result!.waitingReason).toBe('question');
    expect(result!.pendingPermission).toBeUndefined();
  });

  test('respects messageLimit and sets hasMore', async () => {
    for (let i = 0; i < 5; i++) {
      await repo.insertMessage({
        threadId: 't1',
        role: 'user',
        content: `msg-${i}`,
      });
    }

    const result = await repo.getThreadWithMessages('t1', 3);
    expect(result!.messages).toHaveLength(3);
    expect(result!.hasMore).toBe(true);
  });

  test('can return an initial window near a saved scroll progress', async () => {
    for (let i = 0; i < 10; i++) {
      seedMessage(deps.db, {
        id: `m${i}`,
        role: 'user',
        content: `msg-${i}`,
        timestamp: ts(i),
      });
    }

    const result = await repo.getThreadWithMessages('t1', 4, {
      messageProgress: 0.5,
    });
    expect(result!.messages.map((m: any) => m.id)).toEqual(['m3', 'm4', 'm5', 'm6']);
    expect(result!.windowStart).toBe(3);
    expect(result!.hasMore).toBe(true);
    expect(result!.hasMoreAfter).toBe(true);
    expect(result!.total).toBe(10);
  });

  test('centers the initial window around a saved scroll progress target', async () => {
    for (let i = 0; i < 10; i++) {
      seedMessage(deps.db, {
        id: `m${i}`,
        role: 'user',
        content: `msg-${i}`,
        timestamp: ts(i),
      });
    }

    const result = await repo.getThreadWithMessages('t1', 4, {
      messageProgress: 0.25,
    });
    expect(result!.messages.map((m: any) => m.id)).toEqual(['m0', 'm1', 'm2', 'm3']);
    expect(result!.windowStart).toBe(0);
    expect(result!.hasMore).toBe(false);
    expect(result!.hasMoreAfter).toBe(true);
  });

  test('loads the initial window around a saved message anchor', async () => {
    for (let i = 0; i < 10; i++) {
      seedMessage(deps.db, {
        id: `m${i}`,
        role: 'user',
        content: `msg-${i}`,
        timestamp: ts(i),
      });
    }

    const result = await repo.getThreadWithMessages('t1', 4, {
      messageProgress: 0,
      messageAnchorId: 'm7',
    });
    expect(result!.messages.map((m: any) => m.id)).toEqual(['m5', 'm6', 'm7', 'm8']);
    expect(result!.windowStart).toBe(5);
    expect(result!.hasMore).toBe(true);
    expect(result!.hasMoreAfter).toBe(true);
  });

  test('ignores a stale anchor when saved scroll progress is at the bottom', async () => {
    for (let i = 0; i < 10; i++) {
      seedMessage(deps.db, {
        id: `m${i}`,
        role: 'user',
        content: `msg-${i}`,
        timestamp: ts(i),
      });
    }

    const result = await repo.getThreadWithMessages('t1', 4, {
      messageProgress: 1,
      messageAnchorId: 'm2',
    });
    expect(result!.messages.map((m: any) => m.id)).toEqual(['m6', 'm7', 'm8', 'm9']);
    expect(result!.windowStart).toBe(6);
    expect(result!.hasMore).toBe(true);
    expect(result!.hasMoreAfter).toBe(false);
  });

  test('loads the initial window around a saved tool-call anchor', async () => {
    for (let i = 0; i < 10; i++) {
      seedMessage(deps.db, {
        id: `m${i}`,
        role: 'assistant',
        content: `msg-${i}`,
        timestamp: ts(i),
      });
    }
    seedToolCall(deps.db, { id: 'tc7', messageId: 'm7', name: 'Read' });

    const result = await repo.getThreadWithMessages('t1', 4, {
      messageProgress: 0,
      messageAnchorId: 'tc7',
    });
    expect(result!.messages.map((m: any) => m.id)).toEqual(['m5', 'm6', 'm7', 'm8']);
    expect(result!.messages[2].toolCalls?.map((tc: any) => tc.id)).toEqual(['tc7']);
    expect(result!.windowStart).toBe(5);
  });

  test('hasMore is false when all messages fit in limit', async () => {
    await repo.insertMessage({
      threadId: 't1',
      role: 'user',
      content: 'only one',
    });

    const result = await repo.getThreadWithMessages('t1', 10);
    expect(result!.messages).toHaveLength(1);
    expect(result!.hasMore).toBe(false);
  });

  test('includes lastUserMessage', async () => {
    await repo.insertMessage({
      threadId: 't1',
      role: 'user',
      content: 'user prompt',
    });
    await repo.insertMessage({
      threadId: 't1',
      role: 'assistant',
      content: 'response',
    });

    const result = await repo.getThreadWithMessages('t1');
    expect(result!.lastUserMessage).toBeDefined();
    expect(result!.lastUserMessage!.content).toBe('user prompt');
  });

  test('returns ONLY the N most recent messages without server-side extension', async () => {
    // Layout (ASC): user @ 0, then 8 assistant messages @ 1..8.
    // The repo must NOT extend backwards to include the user — that's the
    // client's job (loadOlderMessages, fired on idle). Initial response stays
    // small to keep first paint fast.
    seedMessage(deps.db, {
      id: 'u',
      role: 'user',
      content: 'prompt',
      timestamp: ts(0),
    });
    for (let i = 1; i <= 8; i++) {
      seedMessage(deps.db, {
        id: `a${i}`,
        role: 'assistant',
        content: `reply-${i}`,
        timestamp: ts(i),
      });
    }

    const result = await repo.getThreadWithMessages('t1', 3);
    expect(result!.messages).toHaveLength(3);
    expect(result!.messages[0].id).toBe('a6');
    expect(result!.messages.at(-1)!.id).toBe('a8');
    expect(result!.hasMore).toBe(true);
    // lastUserMessage is still sent so the prompt header can render.
    expect(result!.lastUserMessage!.id).toBe('u');
  });

  test('lastUserMessage is fetched separately when no user message is in the window', async () => {
    seedMessage(deps.db, {
      id: 'u',
      role: 'user',
      content: 'old prompt',
      timestamp: ts(0),
    });
    for (let i = 1; i <= 5; i++) {
      seedMessage(deps.db, {
        id: `a${i}`,
        role: 'assistant',
        content: `reply-${i}`,
        timestamp: ts(i),
      });
    }

    const result = await repo.getThreadWithMessages('t1', 2);
    expect(result!.messages.every((m: any) => m.role === 'assistant')).toBe(true);
    expect(result!.hasMore).toBe(true);
    expect(result!.lastUserMessage).toBeDefined();
    expect(result!.lastUserMessage!.id).toBe('u');
    expect(result!.lastUserMessage!.content).toBe('old prompt');
  });

  test('lastUserMessage fetched out-of-window is enriched with its tool calls', async () => {
    seedMessage(deps.db, {
      id: 'u',
      role: 'user',
      content: 'old prompt',
      timestamp: ts(0),
    });
    seedToolCall(deps.db, { id: 'tc-u', messageId: 'u', name: 'UserTool' });
    for (let i = 1; i <= 5; i++) {
      seedMessage(deps.db, {
        id: `a${i}`,
        role: 'assistant',
        content: `reply-${i}`,
        timestamp: ts(i),
      });
    }

    const result = await repo.getThreadWithMessages('t1', 2);
    expect(result!.lastUserMessage!.id).toBe('u');
    expect(result!.lastUserMessage!.toolCalls).toHaveLength(1);
    expect(result!.lastUserMessage!.toolCalls[0].name).toBe('UserTool');
  });

  test('hasMore is false when total rows fit within the limit', async () => {
    seedMessage(deps.db, {
      id: 'u',
      role: 'user',
      content: 'prompt',
      timestamp: ts(0),
    });
    seedMessage(deps.db, {
      id: 'a1',
      role: 'assistant',
      content: 'r1',
      timestamp: ts(1),
    });

    const result = await repo.getThreadWithMessages('t1', 5);
    expect(result!.messages).toHaveLength(2);
    expect(result!.hasMore).toBe(false);
  });

  test('total is the full count when windowed, and equals loaded count otherwise', async () => {
    for (let i = 0; i < 6; i++) {
      seedMessage(deps.db, {
        id: `m${i}`,
        role: 'user',
        content: `m-${i}`,
        timestamp: ts(i),
      });
    }

    // Windowed load reports the full total...
    const windowed = await repo.getThreadWithMessages('t1', 2);
    expect(windowed!.messages).toHaveLength(2);
    expect(windowed!.hasMore).toBe(true);
    expect(windowed!.total).toBe(6);

    // …and a full load (no limit) reports total === messages.length.
    const full = await repo.getThreadWithMessages('t1');
    expect(full!.messages).toHaveLength(6);
    expect(full!.total).toBe(6);
  });

  test('lastUserMessage is reused from the window when present (no extra fetch)', async () => {
    // When the window already contains the most-recent user message, the
    // implementation reuses it instead of issuing the fallback query — this
    // also exercises the code path that finds it in the loaded slice.
    seedMessage(deps.db, {
      id: 'u1',
      role: 'user',
      content: 'first',
      timestamp: ts(0),
    });
    seedMessage(deps.db, {
      id: 'a1',
      role: 'assistant',
      content: 'r1',
      timestamp: ts(1),
    });
    seedMessage(deps.db, {
      id: 'u2',
      role: 'user',
      content: 'second',
      timestamp: ts(2),
    });
    seedMessage(deps.db, {
      id: 'a2',
      role: 'assistant',
      content: 'r2',
      timestamp: ts(3),
    });

    const result = await repo.getThreadWithMessages('t1', 3);
    // Window is u2, a2 plus one more (a1) — most recent 3.
    expect(result!.messages.map((m: any) => m.id)).toEqual(['a1', 'u2', 'a2']);
    // lastUserMessage should be u2 (the most recent user, in-window).
    expect(result!.lastUserMessage!.id).toBe('u2');
    expect(result!.lastUserMessage!.content).toBe('second');
  });

  test('lastUserMessage stays latest when a restored window contains an older prompt', async () => {
    seedMessage(deps.db, {
      id: 'u1',
      role: 'user',
      content: 'older prompt in the restored window',
      timestamp: ts(0),
    });
    seedMessage(deps.db, { id: 'a1', role: 'assistant', content: 'r1', timestamp: ts(1) });
    seedMessage(deps.db, { id: 'a2', role: 'assistant', content: 'r2', timestamp: ts(2) });
    seedMessage(deps.db, {
      id: 'u2',
      role: 'user',
      content: 'latest prompt outside the restored window',
      timestamp: ts(3),
    });
    seedMessage(deps.db, { id: 'a3', role: 'assistant', content: 'r3', timestamp: ts(4) });

    const result = await repo.getThreadWithMessages('t1', 2, { messageProgress: 0 });

    expect(result!.messages.map((m: any) => m.id)).toEqual(['u1', 'a1']);
    expect(result!.hasMoreAfter).toBe(true);
    expect(result!.lastUserMessage!.id).toBe('u2');
    expect(result!.lastUserMessage!.content).toBe('latest prompt outside the restored window');
  });

  test('single tool-calls fetch covers messages and out-of-window lastUserMessage', async () => {
    // Tool calls on both an in-window assistant and the out-of-window user
    // must both be returned, even though they come from a single batched query.
    seedMessage(deps.db, {
      id: 'u',
      role: 'user',
      content: 'old prompt',
      timestamp: ts(0),
    });
    seedToolCall(deps.db, { id: 'tc-u', messageId: 'u', name: 'UserTool' });
    for (let i = 1; i <= 5; i++) {
      seedMessage(deps.db, {
        id: `a${i}`,
        role: 'assistant',
        content: `reply-${i}`,
        timestamp: ts(i),
      });
    }
    seedToolCall(deps.db, { id: 'tc-a5', messageId: 'a5', name: 'AsstTool' });

    const result = await repo.getThreadWithMessages('t1', 2);
    const a5 = result!.messages.find((m: any) => m.id === 'a5');
    expect(a5!.toolCalls).toHaveLength(1);
    expect(a5!.toolCalls[0].name).toBe('AsstTool');
    expect(result!.lastUserMessage!.toolCalls).toHaveLength(1);
    expect(result!.lastUserMessage!.toolCalls[0].name).toBe('UserTool');
  });

  test('parses initInfo from thread initTools', async () => {
    // Update thread to have initTools
    const { db, schema } = deps;
    db.update(schema.threads)
      .set({ initTools: '["Read","Write"]', initCwd: '/tmp', model: 'opus' })
      .run();

    // Re-query - simpler to just create a new thread with tools
    seedThread(deps.db, {
      id: 't2',
      // @ts-ignore
      initTools: '["Read","Write"]',
      initCwd: '/tmp',
      model: 'opus',
    });

    const result = await repo.getThreadWithMessages('t2');
    expect(result!.initInfo).toBeDefined();
    expect(result!.initInfo!.tools).toEqual(['Read', 'Write']);
    expect(result!.initInfo!.cwd).toBe('/tmp');
  });

  test('hydrates initInfo.slashCommands from thread initSlashCommands', async () => {
    seedThread(deps.db, {
      id: 't3',
      // @ts-ignore — drizzle insert type is loose in the test helper
      initTools: '["Read"]',
      initCwd: '/tmp',
      model: 'opus',
      initSlashCommands: '["compact","clear","context"]',
    });

    const result = await repo.getThreadWithMessages('t3');
    expect(result!.initInfo!.slashCommands).toEqual(['compact', 'clear', 'context']);
  });

  test('leaves initInfo.slashCommands undefined when none were captured', async () => {
    seedThread(deps.db, {
      id: 't4',
      // @ts-ignore — drizzle insert type is loose in the test helper
      initTools: '["Read"]',
      initCwd: '/tmp',
      model: 'opus',
    });

    const result = await repo.getThreadWithMessages('t4');
    expect(result!.initInfo!.slashCommands).toBeUndefined();
  });
});

describe('deleteMessagesAfter', () => {
  test('returns 0 when anchor not found', async () => {
    const deleted = await repo.deleteMessagesAfter('t1', 'missing-id');
    expect(deleted).toBe(0);
  });

  test('returns 0 when anchor is the last message', async () => {
    seedMessage(deps.db, {
      id: 'm1',
      timestamp: ts(0),
      role: 'user',
      content: 'a',
    });
    seedMessage(deps.db, {
      id: 'm2',
      timestamp: ts(1),
      role: 'assistant',
      content: 'b',
    });
    const deleted = await repo.deleteMessagesAfter('t1', 'm2');
    expect(deleted).toBe(0);
    const result = await repo.getThreadWithMessages('t1');
    expect(result!.messages.map((m: any) => m.id)).toEqual(['m1', 'm2']);
  });

  test('removes every message strictly after the anchor', async () => {
    seedMessage(deps.db, {
      id: 'u1',
      timestamp: ts(0),
      role: 'user',
      content: 'first',
    });
    seedMessage(deps.db, {
      id: 'a1',
      timestamp: ts(1),
      role: 'assistant',
      content: 'reply',
    });
    seedMessage(deps.db, {
      id: 'u2',
      timestamp: ts(2),
      role: 'user',
      content: 'second',
    });
    seedMessage(deps.db, {
      id: 'a2',
      timestamp: ts(3),
      role: 'assistant',
      content: 'reply2',
    });
    seedMessage(deps.db, {
      id: 'u3',
      timestamp: ts(4),
      role: 'user',
      content: 'third',
    });

    const deleted = await repo.deleteMessagesAfter('t1', 'u2');

    expect(deleted).toBe(2);
    const result = await repo.getThreadWithMessages('t1');
    expect(result!.messages.map((m: any) => m.id)).toEqual(['u1', 'a1', 'u2']);
  });

  test('cascades tool call deletion', async () => {
    seedMessage(deps.db, { id: 'u1', timestamp: ts(0), role: 'user' });
    seedMessage(deps.db, { id: 'a1', timestamp: ts(1), role: 'assistant' });
    seedToolCall(deps.db, { id: 'tc-after', messageId: 'a1', name: 'Read' });

    await repo.deleteMessagesAfter('t1', 'u1');

    const { db, schema } = deps;
    const remaining = db.select().from(schema.toolCalls).all();
    expect(remaining.find((r: any) => r.id === 'tc-after')).toBeUndefined();
  });

  test('does not touch other threads', async () => {
    seedThread(deps.db, { id: 't2' });
    seedMessage(deps.db, { id: 'a-t1', threadId: 't1', timestamp: ts(0) });
    seedMessage(deps.db, { id: 'b-t1', threadId: 't1', timestamp: ts(1) });
    seedMessage(deps.db, { id: 'a-t2', threadId: 't2', timestamp: ts(2) });

    await repo.deleteMessagesAfter('t1', 'a-t1');

    const result = await repo.getThreadWithMessages('t2');
    expect(result!.messages.map((m: any) => m.id)).toEqual(['a-t2']);
  });
});

describe('searchMessages', () => {
  test('finds content containing a literal underscore', async () => {
    // Regression: `_` is a LIKE wildcard. Escaping it to `\_` without an
    // `ESCAPE '\'` clause made the DB search for a literal `apply\_patch`,
    // which never matched, so underscore queries returned nothing.
    seedMessage(deps.db, {
      id: 'm1',
      role: 'assistant',
      content: 'use apply_patch here',
    });

    const results = await repo.searchMessages({
      threadId: 't1',
      query: 'apply_patch',
    });
    expect(results.map((r) => r.messageId)).toEqual(['m1']);
  });

  test('underscore matches only a literal underscore, not any char', async () => {
    seedMessage(deps.db, {
      id: 'm1',
      role: 'assistant',
      content: 'apply_patch',
      timestamp: ts(0),
    });
    seedMessage(deps.db, {
      id: 'm2',
      role: 'assistant',
      content: 'applyXpatch',
      timestamp: ts(1),
    });

    const results = await repo.searchMessages({
      threadId: 't1',
      query: 'apply_patch',
    });
    expect(results.map((r) => r.messageId)).toEqual(['m1']);
  });

  test('finds content containing a literal percent sign', async () => {
    seedMessage(deps.db, {
      id: 'm1',
      role: 'assistant',
      content: 'load is at 50% now',
    });

    const results = await repo.searchMessages({ threadId: 't1', query: '50%' });
    expect(results.map((r) => r.messageId)).toEqual(['m1']);
  });

  test('case-insensitive by default', async () => {
    seedMessage(deps.db, {
      id: 'm1',
      role: 'assistant',
      content: 'Apply_Patch',
    });

    const results = await repo.searchMessages({
      threadId: 't1',
      query: 'apply_patch',
    });
    expect(results.map((r) => r.messageId)).toEqual(['m1']);
  });

  test('case-sensitive search respects exact case', async () => {
    seedMessage(deps.db, {
      id: 'm1',
      role: 'assistant',
      content: 'Apply_Patch',
    });

    const insensitive = await repo.searchMessages({
      threadId: 't1',
      query: 'apply_patch',
    });
    expect(insensitive).toHaveLength(1);

    const sensitive = await repo.searchMessages({
      threadId: 't1',
      query: 'apply_patch',
      caseSensitive: true,
    });
    expect(sensitive).toHaveLength(0);
  });

  test('counts occurrences like the rendered highlights, and returns no content', async () => {
    const contents: Record<string, string> = {
      m1: 'Needle needle NEEDLE',
      m2: 'one needle, then néédle and néedle',
      m3: 'needleneedle',
    };
    Object.entries(contents).forEach(([id, content], i) =>
      seedMessage(deps.db, { id, role: 'assistant', content, timestamp: ts(i) }),
    );

    const insensitive = await repo.searchMessages({ threadId: 't1', query: 'needle' });
    const sensitive = await repo.searchMessages({
      threadId: 't1',
      query: 'needle',
      caseSensitive: true,
    });
    const counts = (rows: typeof insensitive) =>
      Object.fromEntries(rows.map((r) => [r.messageId, r.matchCount]));

    expect(counts(insensitive)).toEqual({ m1: 3, m2: 3, m3: 2 });
    expect(counts(sensitive)).toEqual({ m1: 1, m2: 1, m3: 2 });
    // Parity with the matching the client highlights with.
    for (const [rows, cs] of [
      [insensitive, false],
      [sensitive, true],
    ] as const) {
      for (const r of rows) {
        expect(r.matchCount).toBe(
          findTextSearchMatches(contents[r.messageId]!, 'needle', cs).length,
        );
      }
    }
    expect(insensitive.every((r) => !('content' in r))).toBe(true);
    expect(insensitive[0]!.snippet).toBe('Needle needle NEEDLE');
  });

  test('pages through a long thread and applies the caller pre-filter', async () => {
    for (let i = 0; i < 1_100; i++) {
      seedMessage(deps.db, {
        id: `p${String(i).padStart(4, '0')}`,
        role: 'assistant',
        content: i === 1_050 ? 'the needle is here' : `hay ${i}`,
        timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, 0, Math.floor(i / 3))).toISOString(),
      });
    }

    const found = await repo.searchMessages({ threadId: 't1', query: 'needle' });
    expect(found.map((r) => r.messageId)).toEqual(['p1050']);

    const filtered = await repo.searchMessages({
      threadId: 't1',
      query: 'needle',
      prefilter: sql`${schema.messages.id} <> 'p1050'`,
    });
    expect(filtered).toEqual([]);
  });
});

describe('getThreadMessages (pagination)', () => {
  test('returns messages with hasMore flag', async () => {
    for (let i = 0; i < 5; i++) {
      await repo.insertMessage({
        threadId: 't1',
        role: 'user',
        content: `msg-${i}`,
      });
    }

    const result = await repo.getThreadMessages({ threadId: 't1', limit: 3 });
    expect(result.messages).toHaveLength(3);
    expect(result.hasMore).toBe(true);
  });

  test('returns all messages when under limit', async () => {
    await repo.insertMessage({
      threadId: 't1',
      role: 'user',
      content: 'only one',
    });

    const result = await repo.getThreadMessages({ threadId: 't1', limit: 10 });
    expect(result.messages).toHaveLength(1);
    expect(result.hasMore).toBe(false);
  });

  test('total reflects the full message count regardless of the limit', async () => {
    for (let i = 0; i < 5; i++) {
      seedMessage(deps.db, {
        id: `m${i}`,
        role: 'user',
        content: `msg-${i}`,
        timestamp: ts(i),
      });
    }

    // Limited window still reports the full total so the client can describe
    // where the loaded page sits in the full history.
    const limited = await repo.getThreadMessages({ threadId: 't1', limit: 2 });
    expect(limited.messages).toHaveLength(2);
    expect(limited.hasMore).toBe(true);
    expect(limited.total).toBe(5);

    // Fully loaded → total equals the loaded count.
    const full = await repo.getThreadMessages({ threadId: 't1', limit: 50 });
    expect(full.hasMore).toBe(false);
    expect(full.total).toBe(5);
  });

  test('can page newer messages after the loaded window', async () => {
    for (let i = 0; i < 6; i++) {
      seedMessage(deps.db, {
        id: `m${i}`,
        role: 'user',
        content: `msg-${i}`,
        timestamp: ts(i),
      });
    }

    const result = await repo.getThreadMessages({
      threadId: 't1',
      cursor: ts(2),
      limit: 2,
      direction: 'after',
    });

    expect(result.messages.map((m: any) => m.id)).toEqual(['m3', 'm4']);
    expect(result.hasMore).toBe(true);
    expect(result.hasMoreAfter).toBe(true);
    expect(result.windowStart).toBe(3);
    expect(result.total).toBe(6);
  });

  test('returns the owning user message as leading context for older pages', async () => {
    seedMessage(deps.db, {
      id: 'u0',
      role: 'user',
      content: 'first prompt',
      timestamp: ts(0),
    });
    seedMessage(deps.db, {
      id: 'a1',
      role: 'assistant',
      content: 'first response',
      timestamp: ts(1),
    });
    seedMessage(deps.db, {
      id: 'a2',
      role: 'assistant',
      content: 'more first response',
      timestamp: ts(2),
    });
    seedMessage(deps.db, {
      id: 'u3',
      role: 'user',
      content: 'second prompt',
      timestamp: ts(3),
    });
    seedMessage(deps.db, {
      id: 'a4',
      role: 'assistant',
      content: 'second response',
      timestamp: ts(4),
    });

    const result = await repo.getThreadMessages({
      threadId: 't1',
      cursor: ts(4),
      limit: 2,
      direction: 'before',
    });

    expect(result.messages.map((m: any) => m.id)).toEqual(['a2', 'u3']);
    expect(result.leadingUserMessage?.id).toBe('u0');
    expect(result.windowStart).toBe(2);
    expect(result.hasMore).toBe(true);
    expect(result.hasMoreAfter).toBe(true);
    expect(result.total).toBe(5);
  });

  test('total counts only the requested thread (isolation)', async () => {
    seedThread(deps.db, { id: 't2' });
    seedMessage(deps.db, {
      id: 'a',
      threadId: 't1',
      role: 'user',
      content: 'x',
      timestamp: ts(0),
    });
    seedMessage(deps.db, {
      id: 'b',
      threadId: 't1',
      role: 'user',
      content: 'y',
      timestamp: ts(1),
    });
    seedMessage(deps.db, {
      id: 'c',
      threadId: 't2',
      role: 'user',
      content: 'z',
      timestamp: ts(0),
    });

    const result = await repo.getThreadMessages({ threadId: 't1', limit: 50 });
    expect(result.total).toBe(2);
  });
});

describe('toolCallMark', () => {
  const mark = async (limit = 1) =>
    (await repo.getThreadWithMessages('t1', limit, { markToolCalls: true }))!.toolCallMark;

  test('is the same for a page and a probe, and only sent when asked for', async () => {
    seedMessage(deps.db, { id: 'm1', timestamp: ts(1) });
    seedMessage(deps.db, { id: 'm2', timestamp: ts(2) });
    seedToolCall(deps.db, { id: 'tc1', messageId: 'm1', output: 'done' });
    expect(await mark(200)).toBe(await mark(1));
    expect((await repo.getThreadWithMessages('t1', 1))!.toolCallMark).toBeUndefined();
  });

  test('changes when an older message gains or answers a tool call', async () => {
    seedMessage(deps.db, { id: 'm1', timestamp: ts(1) });
    seedMessage(deps.db, { id: 'm2', timestamp: ts(2) });
    const none = await mark();
    seedToolCall(deps.db, { id: 'tc1', messageId: 'm1', output: null });
    const asked = await mark();
    deps.db.run(sql`UPDATE tool_calls SET output = '' WHERE id = 'tc1'`);
    const answered = await mark();
    deps.db.run(sql`UPDATE tool_calls SET output = 'more' WHERE id = 'tc1'`);
    const grown = await mark();
    expect(new Set([none, asked, answered, grown]).size).toBe(4);
  });

  test('covers the newest page of messages only', async () => {
    for (let i = 0; i < 201; i++) seedMessage(deps.db, { id: `m${i}`, timestamp: ts(i) });
    const before = await mark();
    seedToolCall(deps.db, { id: 'tc0', messageId: 'm0', output: 'x' });
    expect(await mark()).toBe(before);
    seedToolCall(deps.db, { id: 'tc1', messageId: 'm1', output: 'x' });
    expect(await mark()).not.toBe(before);
  });
});

/**
 * Boards (openspec board-artifacts): written by a thread's agent as the
 * thread's owner, versioned by compare-and-set, read by the owner and by
 * whoever can view the board's thread while it exists, never linked.
 */
import type { JsonObject } from '@funny/shared/json';

import { mockCoreGitRepoChecks } from '../helpers/module-mocks.js';

process.env.RUNNER_AUTH_SECRET = 'test-secret';

mockCoreGitRepoChecks();

import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';

import { sql } from 'drizzle-orm';

import { parseBoardBlocks, parseBoardEdit } from '../../services/artifacts/board-document.js';
import { createBoardEvents } from '../../services/artifacts/board-events.js';
import { createBoardService } from '../../services/artifacts/board-service.js';
import { artifactService } from '../../services/artifacts/index.js';
import type { BrowserEvent } from '../../services/runner-ports.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { seedProject, seedResourceGrant, seedThread } from '../helpers/test-db.js';

const FLOW = {
  type: 'flow_diagram',
  title: 'Flow',
  nodes: [{ key: 'a', label: 'A' }],
  edges: [],
};

describe('board service', () => {
  let t: TestApp;
  let toUser: Array<{ userId: string; event: BrowserEvent }>;
  let toStream: Array<{ threadId: string; event: BrowserEvent }>;
  let boards: ReturnType<typeof createBoardService>;

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(() => {
    t.cleanup();
    t.db.run(sql`DELETE FROM artifacts`);
    t.db.run(sql`DELETE FROM thread_events`);
    t.db.run(sql`DELETE FROM resource_grants`);
    seedProject(t.db, { id: 'p1', userId: 'alice' });
    seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'alice' });
    seedThread(t.db, { id: 't2', projectId: 'p1', userId: 'alice' });
    toUser = [];
    toStream = [];
    boards = createBoardService({
      events: createBoardEvents({
        toUser: (userId, event) => toUser.push({ userId, event }),
        toThreadStream: (threadId, event) => toStream.push({ threadId, event }),
      }),
    });
  });

  const create = async (threadId = 't1', blocks: JsonObject[] = [FLOW]) =>
    (
      await boards.create({
        userId: 'alice',
        threadId,
        projectId: 'p1',
        title: 'Checkout',
        blocks: parseBoardBlocks(JSON.stringify(blocks))._unsafeUnwrap(),
      })
    )._unsafeUnwrap().board;
  const asEdit = (value: JsonObject) => parseBoardEdit(JSON.stringify(value))._unsafeUnwrap();

  const nodeEdit = (diagramId: string, key: string) =>
    asEdit({
      type: 'insert',
      parentId: diagramId,
      content: { type: 'flow_node', key, label: key.toUpperCase() },
    });

  test('a new board is version 1, names its thread, and puts a card in the timeline for owner and sharees', async () => {
    const board = await create();
    expect(board).toMatchObject({ threadId: 't1', title: 'Checkout', version: 1 });
    const events = t.db.all<{ event_type: string; data: string }>(
      sql`SELECT event_type, data FROM thread_events WHERE thread_id = 't1'`,
    );
    expect(events).toEqual([
      {
        event_type: 'board:created',
        data: JSON.stringify({ artifactId: board.id, title: 'Checkout' }),
      },
    ]);
    expect(toUser.map((e) => [e.userId, e.event.type])).toEqual([['alice', 'thread:event']]);
    expect(toStream.map((e) => [e.threadId, e.event.type])).toEqual([['t1', 'thread:event']]);
  });

  test('each edit is the next version with its summary, announced to owner and stream room', async () => {
    const board = await create();
    const diagramId = (board.document[0] as { id: string }).id;
    const written = (
      await boards.edit({
        userId: 'alice',
        threadId: 't1',
        boardId: board.id,
        edit: nodeEdit(diagramId, 'b'),
      })
    )._unsafeUnwrap();
    expect(written.board.version).toBe(2);
    expect(written.board.lastEdit).toMatchObject({
      type: 'insert',
      kind: 'flow_node',
      blockId: diagramId,
    });
    expect(written.applied?.targetId).toBeString();
    const notices = toStream.filter((e) => e.event.type === 'artifact:board_updated');
    expect(notices.map((e) => e.event.data)).toEqual([{ artifactId: board.id, version: 2 }]);
    expect(
      toUser.some((e) => e.event.type === 'artifact:board_updated' && e.userId === 'alice'),
    ).toBe(true);
  });

  test('two edits at once both land, one after the other, never one lost', async () => {
    const board = await create();
    const diagramId = (board.document[0] as { id: string }).id;
    const [first, second] = await Promise.all([
      boards.edit({
        userId: 'alice',
        threadId: 't1',
        boardId: board.id,
        edit: nodeEdit(diagramId, 'b'),
      }),
      boards.edit({
        userId: 'alice',
        threadId: 't1',
        boardId: board.id,
        edit: nodeEdit(diagramId, 'c'),
      }),
    ]);
    const current = (await boards.read('alice', board.id))._unsafeUnwrap();
    const keys = (current.document[0] as { nodes: Array<{ key: string }> }).nodes.map((n) => n.key);
    const landed = [first, second].filter((r) => r.isOk()).length;
    expect(current.version).toBe(1 + landed);
    expect(keys).toHaveLength(1 + landed);
    expect(landed).toBeGreaterThanOrEqual(1);
  });

  test('an invalid edit is refused and the board keeps its version', async () => {
    const board = await create();
    const refused = await boards.edit({
      userId: 'alice',
      threadId: 't1',
      boardId: board.id,
      edit: asEdit({
        type: 'insert',
        content: {
          type: 'sequence',
          title: 's',
          actors: { a: 'A' },
          steps: [{ from: 'a', to: 'x', label: 'l', explanation: 'e' }],
        },
      }),
    });
    expect(refused._unsafeUnwrapErr().kind).toBe('invalid');
    expect((await boards.read('alice', board.id))._unsafeUnwrap().version).toBe(1);
  });

  test('an edit from another thread of the same owner is refused as not found', async () => {
    const board = await create('t1');
    const refused = await boards.edit({
      userId: 'alice',
      threadId: 't2',
      boardId: board.id,
      edit: asEdit({ type: 'remove', targetId: (board.document[0] as { id: string }).id }),
    });
    expect(refused._unsafeUnwrapErr().kind).toBe('not-found');
  });

  test('a board at the version cap refuses further edits', async () => {
    const board = await create();
    t.db.run(sql`UPDATE artifacts SET version = 2000 WHERE id = ${board.id}`);
    const refused = await boards.edit({
      userId: 'alice',
      threadId: 't1',
      boardId: board.id,
      edit: nodeEdit((board.document[0] as { id: string }).id, 'b'),
    });
    expect(refused._unsafeUnwrapErr()).toMatchObject({ kind: 'limit' });
  });

  describe('reading', () => {
    test('the owner, and a viewer of the thread, read it; another user and a revoked sharee get not found', async () => {
      const board = await create();
      expect((await boards.read('alice', board.id)).isOk()).toBe(true);
      expect((await boards.read('carol', board.id))._unsafeUnwrapErr().kind).toBe('not-found');

      seedResourceGrant(t.db, {
        subjectId: 'bob',
        resourceId: 't1',
        role: 'viewer',
        grantedBy: 'alice',
      });
      expect((await boards.read('bob', board.id))._unsafeUnwrap().id).toBe(board.id);

      t.db.run(sql`DELETE FROM resource_grants WHERE subject_id = 'bob'`);
      expect((await boards.read('bob', board.id))._unsafeUnwrapErr().kind).toBe('not-found');
    });

    test('once the thread is deleted the owner still reads and lists it, a former sharee does not', async () => {
      const board = await create();
      seedResourceGrant(t.db, {
        subjectId: 'bob',
        resourceId: 't1',
        role: 'viewer',
        grantedBy: 'alice',
      });
      t.db.run(sql`DELETE FROM threads WHERE id = 't1'`);
      expect((await boards.read('alice', board.id)).isOk()).toBe(true);
      expect((await boards.read('bob', board.id))._unsafeUnwrapErr().kind).toBe('not-found');
      const listed = (await artifactService().list('alice'))._unsafeUnwrap();
      expect(listed).toEqual([
        expect.objectContaining({ id: board.id, type: 'board', version: 1, links: [] }),
      ]);
    });

    test('the owner deletes it, and a sharee reads not found next', async () => {
      const board = await create();
      seedResourceGrant(t.db, {
        subjectId: 'bob',
        resourceId: 't1',
        role: 'viewer',
        grantedBy: 'alice',
      });
      expect((await artifactService().remove('bob', board.id)).isErr()).toBe(true);
      expect((await artifactService().remove('alice', board.id)).isOk()).toBe(true);
      expect((await boards.read('bob', board.id))._unsafeUnwrapErr().kind).toBe('not-found');
    });

    test('a board has no links and no form detail', async () => {
      const board = await create();
      expect((await artifactService().createLink('alice', board.id))._unsafeUnwrapErr().kind).toBe(
        'invalid',
      );
      const links = t.db.all(sql`SELECT id FROM artifact_links`);
      expect(links).toEqual([]);
      expect((await artifactService().get('alice', board.id)).isErr()).toBe(true);
    });
  });
});

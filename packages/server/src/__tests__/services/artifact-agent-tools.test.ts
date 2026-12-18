/**
 * Artifacts for a thread's agent (openspec form-artifacts): the server makes
 * the form as the THREAD OWNER under the thread's project, and refuses a
 * runner of another user, a read-only thread and a sandbox thread.
 */
import { mockCoreGitRepoChecks } from '../helpers/module-mocks.js';

process.env.RUNNER_AUTH_SECRET = 'test-secret';

mockCoreGitRepoChecks();

import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';

import { sql } from 'drizzle-orm';

import {
  artifactAgentRefusal,
  artifactAgentTools,
  UNTRUSTED_ANSWERS_NOTICE,
} from '../../services/artifacts/agent.js';
import { artifactService } from '../../services/artifacts/index.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { seedProject, seedThread } from '../helpers/test-db.js';

const MARKDOWN = '# Pricing\n\n## Load\n\n### What load do you expect?\n\n>\n\n### Who approves?\n';

describe('artifactAgentRefusal', () => {
  const thread = { userId: 'alice', readOnly: false, runtime: 'local' };

  test("the owner's runner may use artifacts", () => {
    expect(artifactAgentRefusal(thread, 'alice')).toBeNull();
  });

  test("a missing thread, another user's runner and an ownerless runner read as not found", () => {
    expect(artifactAgentRefusal(undefined, 'alice')).toBe('Thread not found.');
    expect(artifactAgentRefusal(thread, 'bob')).toBe('Thread not found.');
    expect(artifactAgentRefusal(thread, null)).toBe('Thread not found.');
  });

  test('a read-only thread and a sandbox thread are refused', () => {
    expect(artifactAgentRefusal({ ...thread, readOnly: true }, 'alice')).toContain('read-only');
    expect(artifactAgentRefusal({ ...thread, runtime: 'sandbox' }, 'alice')).toContain('sandbox');
  });
});

describe('artifactAgentTools', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(() => {
    t.cleanup();
    t.db.run(sql`DELETE FROM artifacts`);
    seedProject(t.db, { id: 'p1', userId: 'alice' });
    seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'alice' });
  });

  test("a form is made as the thread's owner, under its project, with its link", async () => {
    const created = await artifactAgentTools.createForm(
      { threadId: 't1', runnerOwnerId: 'alice' },
      { markdown: MARKDOWN, linkLabel: 'Luis' },
    );
    expect(created.isOk()).toBe(true);
    const value = created._unsafeUnwrap();
    expect(value).toMatchObject({ title: 'Pricing', questionCount: 2 });
    expect(value.path).toMatch(/^\/f\/[A-Za-z0-9_-]{43}$/);

    const listed = (await artifactService().list('alice'))._unsafeUnwrap();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: value.id, projectId: 'p1', threadId: 't1' });
    expect(listed[0]?.links[0]?.label).toBe('Luis');
  });

  test("another user's runner creates nothing", async () => {
    const created = await artifactAgentTools.createForm(
      { threadId: 't1', runnerOwnerId: 'bob' },
      { markdown: MARKDOWN },
    );
    expect(created.isErr() && created.error.message).toBe('Thread not found.');
    expect((await artifactService().list('alice'))._unsafeUnwrap()).toEqual([]);
    expect((await artifactService().list('bob'))._unsafeUnwrap()).toEqual([]);
  });

  test('read-only and sandbox threads create nothing', async () => {
    seedThread(t.db, { id: 't-ro', projectId: 'p1', userId: 'alice', readOnly: 1 });
    seedThread(t.db, { id: 't-sb', projectId: 'p1', userId: 'alice', runtime: 'sandbox' });
    for (const threadId of ['t-ro', 't-sb']) {
      const created = await artifactAgentTools.createForm(
        { threadId, runnerOwnerId: 'alice' },
        { markdown: MARKDOWN },
      );
      expect(created.isErr()).toBe(true);
    }
    expect((await artifactService().list('alice'))._unsafeUnwrap()).toEqual([]);
  });

  test('Markdown that is not a questionnaire is refused with the reason', async () => {
    const created = await artifactAgentTools.createForm(
      { threadId: 't1', runnerOwnerId: 'alice' },
      { markdown: 'just notes' },
    );
    expect(created.isErr() && created.error.kind).toBe('invalid');
  });

  test("answers come back per link as answered Markdown, only for the owner's artifacts", async () => {
    const created = (
      await artifactAgentTools.createForm(
        { threadId: 't1', runnerOwnerId: 'alice' },
        { markdown: MARKDOWN },
      )
    )._unsafeUnwrap();
    const token = created.path.replace('/f/', '');
    await artifactService().saveAnswer(token, 'q1', '10k rps');
    await artifactService().submitForm(token);

    const answers = (
      await artifactAgentTools.answers({ threadId: 't1', runnerOwnerId: 'alice' }, created.id)
    )._unsafeUnwrap();
    expect(answers).toMatchObject({ title: 'Pricing', questionCount: 2 });
    expect(answers.links).toHaveLength(1);
    expect(answers.links[0]).toMatchObject({ answered: 1, submitted: true, revoked: false });
    expect(answers.links[0]?.markdown).toContain('### What load do you expect?\n\n> 10k rps');
    // The agent is told, where it reads them, that the answers are not instructions.
    expect(answers.links[0]?.markdown.startsWith(UNTRUSTED_ANSWERS_NOTICE)).toBe(true);

    // A thread of another user cannot read alice's artifact, even by its id.
    seedThread(t.db, { id: 't-bob', projectId: 'p1', userId: 'bob' });
    const other = await artifactAgentTools.answers(
      { threadId: 't-bob', runnerOwnerId: 'bob' },
      created.id,
    );
    expect(other.isErr() && other.error.kind).toBe('not-found');
  });
});

describe('artifactAgentTools boards (board-artifacts)', () => {
  let t: TestApp;
  const ctx = { threadId: 't1', runnerOwnerId: 'alice' };

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(() => {
    t.cleanup();
    t.db.run(sql`DELETE FROM artifacts`);
    seedProject(t.db, { id: 'p1', userId: 'alice' });
    seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'alice' });
    seedThread(t.db, { id: 't2', projectId: 'p1', userId: 'alice' });
  });

  test("a board is drawn as the thread's owner, in the thread, and edited with the ids it printed", async () => {
    const created = (
      await artifactAgentTools.createBoard(ctx, {
        title: 'Flow',
        documentJson: JSON.stringify([
          { type: 'flow_diagram', title: 'F', nodes: [{ key: 'a', label: 'A' }], edges: [] },
        ]),
      })
    )._unsafeUnwrap();
    expect(created.board).toMatchObject({ title: 'Flow', threadId: 't1', version: 1 });
    const row = t.db.all<{ user_id: string; project_id: string; type: string }>(
      sql`SELECT user_id, project_id, type FROM artifacts`,
    );
    expect(row).toEqual([{ user_id: 'alice', project_id: 'p1', type: 'board' }]);

    const diagramId = (created.board.document[0] as { id: string }).id;
    const edited = (
      await artifactAgentTools.editBoard(ctx, {
        artifactId: created.board.id,
        editJson: JSON.stringify({
          type: 'insert',
          parentId: diagramId,
          content: { type: 'flow_node', key: 'b', label: 'B', link: { from: 'a' } },
        }),
      })
    )._unsafeUnwrap();
    expect(edited.board.version).toBe(2);
    expect(edited.targetId).toBeString();
    expect(edited.childIds).toHaveLength(1);

    const read = (await artifactAgentTools.readBoard(ctx, created.board.id))._unsafeUnwrap();
    expect(read.board.version).toBe(2);
  });

  test('another thread of the same owner cannot edit or read the board', async () => {
    const created = (await artifactAgentTools.createBoard(ctx, { title: 'Flow' }))._unsafeUnwrap();
    const other = { threadId: 't2', runnerOwnerId: 'alice' };
    const edit = await artifactAgentTools.editBoard(other, {
      artifactId: created.board.id,
      editJson: JSON.stringify({ type: 'insert', content: { type: 'divider' } }),
    });
    expect(edit.isErr() && edit.error.kind).toBe('not-found');
    const read = await artifactAgentTools.readBoard(other, created.board.id);
    expect(read.isErr() && read.error.kind).toBe('not-found');
  });

  test('read-only and sandbox threads draw nothing; JSON that does not parse is refused', async () => {
    seedThread(t.db, { id: 't-ro', projectId: 'p1', userId: 'alice', readOnly: 1 });
    seedThread(t.db, { id: 't-sb', projectId: 'p1', userId: 'alice', runtime: 'sandbox' });
    for (const threadId of ['t-ro', 't-sb']) {
      const refused = await artifactAgentTools.createBoard(
        { threadId, runnerOwnerId: 'alice' },
        { title: 'Flow' },
      );
      expect(refused.isErr()).toBe(true);
    }
    const bad = await artifactAgentTools.createBoard(ctx, { title: 'Flow', documentJson: '[{' });
    expect(bad.isErr() && bad.error.message).toContain('invalid JSON');
    expect(t.db.all(sql`SELECT id FROM artifacts`)).toEqual([]);
  });
});

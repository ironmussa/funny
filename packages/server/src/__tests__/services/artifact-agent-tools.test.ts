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
import { resetRunnerScopeCache, setProjectDedicatedRunner } from '../../services/runner-scope.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { seedProject, seedRunner, seedThread } from '../helpers/test-db.js';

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
    resetRunnerScopeCache();
    seedRunner(t.db, { id: 'r1', userId: 'alice', token: 'tok-r1' });
  });

  test("a form is made as the thread's owner, under its project, with its link", async () => {
    const created = await artifactAgentTools.createForm(
      { threadId: 't1', runnerOwnerId: 'alice', runnerId: 'r1' },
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
      { threadId: 't1', runnerOwnerId: 'bob', runnerId: 'r1' },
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
        { threadId, runnerOwnerId: 'alice', runnerId: 'r1' },
        { markdown: MARKDOWN },
      );
      expect(created.isErr()).toBe(true);
    }
    expect((await artifactService().list('alice'))._unsafeUnwrap()).toEqual([]);
  });

  test('Markdown that is not a questionnaire is refused with the reason', async () => {
    const created = await artifactAgentTools.createForm(
      { threadId: 't1', runnerOwnerId: 'alice', runnerId: 'r1' },
      { markdown: 'just notes' },
    );
    expect(created.isErr() && created.error.kind).toBe('invalid');
  });

  test("answers come back per link as answered Markdown, only for the owner's artifacts", async () => {
    const created = (
      await artifactAgentTools.createForm(
        { threadId: 't1', runnerOwnerId: 'alice', runnerId: 'r1' },
        { markdown: MARKDOWN },
      )
    )._unsafeUnwrap();
    const token = created.path.replace('/f/', '');
    await artifactService().saveAnswer(token, 'q1', '10k rps');
    await artifactService().submitForm(token);

    const answers = (
      await artifactAgentTools.answers(
        { threadId: 't1', runnerOwnerId: 'alice', runnerId: 'r1' },
        created.id,
      )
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
      { threadId: 't-bob', runnerOwnerId: 'bob', runnerId: 'r1' },
      created.id,
    );
    expect(other.isErr() && other.error.kind).toBe('not-found');
  });

  test('a dedicated runner reads no answers of a project outside its scope', async () => {
    seedProject(t.db, { id: 'p2', userId: 'alice', path: '/b' });
    seedThread(t.db, { id: 't2', projectId: 'p2', userId: 'alice' });
    seedRunner(t.db, { id: 'dedicated', userId: 'alice', token: 'tok-d', role: 'dedicated' });
    expect((await setProjectDedicatedRunner('p1', 'alice', 'dedicated')).ok).toBe(true);
    const formOn = async (threadId: string) =>
      (
        await artifactAgentTools.createForm(
          { threadId, runnerOwnerId: 'alice', runnerId: 'dedicated' },
          { markdown: MARKDOWN },
        )
      )._unsafeUnwrap().id;
    const answers = async (artifactId: string) =>
      artifactAgentTools.answers(
        { threadId: 't1', runnerOwnerId: 'alice', runnerId: 'dedicated' },
        artifactId,
      );

    expect((await answers(await formOn('t1'))).isOk()).toBe(true);
    expect((await answers(await formOn('t2')))._unsafeUnwrapErr().message).toBe(
      'This runner may not read that artifact.',
    );
  });
});

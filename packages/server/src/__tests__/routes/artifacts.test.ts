/**
 * Artifacts (openspec form-artifacts): the owner's `artifacts` tRPC procedures
 * and the public form routes a respondent uses with a link and no session.
 */
import { mockCoreGitRepoChecks } from '../helpers/module-mocks.js';

process.env.RUNNER_AUTH_SECRET = 'test-secret';

mockCoreGitRepoChecks();

import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';

import { sql } from 'drizzle-orm';

import { parseBoardBlocks } from '../../services/artifacts/board-document.js';
import { boardService } from '../../services/artifacts/index.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { seedProject, seedResourceGrant, seedThread } from '../helpers/test-db.js';

const MARKDOWN = `# Pricing discovery

**Purpose:** decide the launch price.

## Context

We launch in March.

## Load

### What load do you expect?

_Why this matters: it sizes the first deployment._

>

### Who approves discounts?

>

## Anything else?
`;

describe('artifacts', () => {
  let t: TestApp;

  const headersFor = (userId: string) => ({
    'X-Test-User-Id': userId,
    'Content-Type': 'application/json',
  });

  const query = async (userId: string, path: string, input: unknown) => {
    const res = await t.app.request(
      `/api/trpc/${path}?input=${encodeURIComponent(JSON.stringify(input))}`,
      { headers: headersFor(userId) },
    );
    return { status: res.status, body: await res.json() };
  };

  const mutate = async (userId: string, path: string, input: unknown) => {
    const res = await t.app.request(`/api/trpc/${path}`, {
      method: 'POST',
      headers: headersFor(userId),
      body: JSON.stringify(input),
    });
    return { status: res.status, body: await res.json() };
  };

  /** A request with no session at all: what a respondent's browser sends. */
  const publicRequest = async (path: string, init?: { method: string; body?: unknown }) => {
    const res = await t.app.request(`/api/public/forms/${path}`, {
      method: init?.method ?? 'GET',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.9' },
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    });
    return { status: res.status, body: await res.json() };
  };

  const createForm = async (userId = 'alice', extra: Record<string, unknown> = {}) => {
    const created = await mutate(userId, 'artifacts.createForm', { markdown: MARKDOWN, ...extra });
    expect(created.status).toBe(200);
    const data = created.body.result.data;
    return {
      id: data.artifact.id as string,
      linkId: data.link.link.id as string,
      token: (data.link.path as string).replace('/f/', ''),
    };
  };

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(() => {
    t.cleanup();
    t.db.run(sql`DELETE FROM artifacts`);
  });

  test('a form is made from a questionnaire with its first link', async () => {
    const created = await mutate('alice', 'artifacts.createForm', {
      markdown: MARKDOWN,
      linkLabel: 'Luis',
    });
    const { artifact, link } = created.body.result.data;
    expect(artifact).toMatchObject({ type: 'form', title: 'Pricing discovery', questionCount: 3 });
    expect(link.path).toMatch(/^\/f\/[A-Za-z0-9_-]{43}$/);
    expect(link.link).toMatchObject({ label: 'Luis', answered: 0 });

    const listed = await query('alice', 'artifacts.list', {});
    expect(listed.body.result.data).toHaveLength(1);
    // The token is answered once: neither it nor its hash is ever listed.
    expect(JSON.stringify(listed.body)).not.toContain(link.path.replace('/f/', ''));
    expect(JSON.stringify(listed.body)).not.toContain('tokenHash');
  });

  test('Markdown that is not a questionnaire is refused and nothing is stored', async () => {
    const created = await mutate('alice', 'artifacts.createForm', { markdown: '# Notes\n\nText.' });
    expect(created.status).toBe(400);
    expect(created.body.error.message).toContain('no questions');
    expect((await query('alice', 'artifacts.list', {})).body.result.data).toEqual([]);
  });

  test("another user's artifact is not found, to read or to change", async () => {
    const { id, linkId } = await createForm('alice');
    expect((await query('bob', 'artifacts.get', { id })).status).toBe(404);
    expect((await mutate('bob', 'artifacts.createLink', { id })).status).toBe(404);
    expect((await mutate('bob', 'artifacts.revokeLink', { id, linkId })).status).toBe(404);
    expect((await mutate('bob', 'artifacts.remove', { id })).status).toBe(404);
    expect((await query('bob', 'artifacts.list', {})).body.result.data).toEqual([]);
    expect((await query('alice', 'artifacts.get', { id })).status).toBe(200);
  });

  test('a project the creator cannot view is not found', async () => {
    const created = await mutate('alice', 'artifacts.createForm', {
      markdown: MARKDOWN,
      projectId: 'no-such-project',
    });
    expect(created.status).toBe(404);
    expect((await query('alice', 'artifacts.list', {})).body.result.data).toEqual([]);
  });

  test('a respondent reads, answers and resumes with the link and no session', async () => {
    const { id, linkId, token } = await createForm();

    const opened = await publicRequest(token);
    expect(opened.status).toBe(200);
    expect(opened.body.content.title).toBe('Pricing discovery');
    expect(opened.body.answers).toEqual({});

    const saved = await publicRequest(`${token}/answers`, {
      method: 'PUT',
      body: { questionId: 'q1', answer: '10k requests per second' },
    });
    expect(saved.body).toEqual({ ok: true, answered: 1 });
    await publicRequest(`${token}/answers`, {
      method: 'PUT',
      body: { questionId: 'q2', answer: 'first draft' },
    });
    // Saving again replaces; an empty answer removes.
    await publicRequest(`${token}/answers`, {
      method: 'PUT',
      body: { questionId: 'q2', answer: 'The CFO' },
    });
    const cleared = await publicRequest(`${token}/answers`, {
      method: 'PUT',
      body: { questionId: 'q1', answer: '   ' },
    });
    expect(cleared.body.answered).toBe(1);

    const resumed = await publicRequest(token);
    expect(resumed.body.answers).toEqual({ q2: 'The CFO' });

    const submitted = await publicRequest(`${token}/submit`, { method: 'POST' });
    expect(submitted.status).toBe(200);
    const again = await publicRequest(`${token}/submit`, { method: 'POST' });
    expect(again.body.submittedAt).toBe(submitted.body.submittedAt);

    const detail = (await query('alice', 'artifacts.get', { id })).body.result.data;
    expect(detail.links[0]).toMatchObject({ id: linkId, answered: 1 });
    expect(detail.links[0].openedAt).toBeString();
    expect(detail.links[0].submittedAt).toBe(submitted.body.submittedAt);
    expect(detail.responses).toEqual([{ linkId, answers: { q2: 'The CFO' } }]);
  });

  test('an answer is stored without invisible or control characters', async () => {
    const { token } = await createForm();
    const saved = await publicRequest(`${token}/answers`, {
      method: 'PUT',
      body: { questionId: 'q1', answer: 'pay\u202Eeeyolpme\u200B \u001B[2Jnow\r\nline 2\u{E0041}' },
    });
    expect(saved.status).toBe(200);
    expect((await publicRequest(token)).body.answers).toEqual({ q1: 'payeeyolpme [2Jnow\nline 2' });
  });

  test('an answer for a question the form lacks, or a longer one than allowed, is refused', async () => {
    const { token } = await createForm();
    const unknown = await publicRequest(`${token}/answers`, {
      method: 'PUT',
      body: { questionId: 'q99', answer: 'x' },
    });
    expect(unknown.status).toBe(400);
    const tooLong = await publicRequest(`${token}/answers`, {
      method: 'PUT',
      body: { questionId: 'q1', answer: 'x'.repeat(10_001) },
    });
    expect(tooLong.status).toBe(400);
    const extraField = await publicRequest(`${token}/answers`, {
      method: 'PUT',
      body: { questionId: 'q1', answer: 'x', linkId: 'other' },
    });
    expect(extraField.status).toBe(400);
    expect((await publicRequest(token)).body.answers).toEqual({});
  });

  test('a body over the limit is refused before it is read', async () => {
    const { token } = await createForm();
    const res = await publicRequest(`${token}/answers`, {
      method: 'PUT',
      body: { questionId: 'q1', answer: 'x'.repeat(70_000) },
    });
    expect(res.status).toBe(413);
  });

  test('a revoked link answers like a token that never existed', async () => {
    const { id, linkId, token } = await createForm();
    await publicRequest(`${token}/answers`, {
      method: 'PUT',
      body: { questionId: 'q1', answer: 'kept' },
    });
    expect((await mutate('alice', 'artifacts.revokeLink', { id, linkId })).status).toBe(200);
    // Revoking is once: the second attempt finds no open link.
    expect((await mutate('alice', 'artifacts.revokeLink', { id, linkId })).status).toBe(404);

    const unknown = await publicRequest('A'.repeat(43));
    const revoked = await publicRequest(token);
    expect(revoked).toEqual(unknown);
    expect(revoked.status).toBe(404);
    const write = await publicRequest(`${token}/answers`, {
      method: 'PUT',
      body: { questionId: 'q1', answer: 'late' },
    });
    expect(write.status).toBe(404);
    expect((await publicRequest(`${token}/submit`, { method: 'POST' })).status).toBe(404);
    expect((await publicRequest('not-a-token')).status).toBe(404);

    // The owner still reads what was answered before the link was revoked.
    const detail = (await query('alice', 'artifacts.get', { id })).body.result.data;
    expect(detail.responses[0].answers).toEqual({ q1: 'kept' });
  });

  test('each link keeps its own answers, and an artifact has a bounded number of links', async () => {
    const { id, token } = await createForm();
    const second = await mutate('alice', 'artifacts.createLink', { id, label: 'Marta' });
    const otherToken = second.body.result.data.path.replace('/f/', '');
    await publicRequest(`${token}/answers`, {
      method: 'PUT',
      body: { questionId: 'q1', answer: 'from Luis' },
    });
    await publicRequest(`${otherToken}/answers`, {
      method: 'PUT',
      body: { questionId: 'q1', answer: 'from Marta' },
    });
    expect((await publicRequest(token)).body.answers).toEqual({ q1: 'from Luis' });
    expect((await publicRequest(otherToken)).body.answers).toEqual({ q1: 'from Marta' });

    for (let i = 2; i < 50; i += 1) {
      expect((await mutate('alice', 'artifacts.createLink', { id })).status).toBe(200);
    }
    expect((await mutate('alice', 'artifacts.createLink', { id })).status).toBe(409);
  });

  test('answers export as the questionnaire with quoted answers', async () => {
    const { id, linkId, token } = await createForm();
    await publicRequest(`${token}/answers`, {
      method: 'PUT',
      body: { questionId: 'q2', answer: 'The CFO\n## Not a theme' },
    });
    const exported = await query('alice', 'artifacts.answersMarkdown', { id, linkId });
    const markdown: string = exported.body.result.data.markdown;
    expect(markdown).toContain('### Who approves discounts?\n\n> The CFO\n> ## Not a theme\n');
    expect(markdown).toContain('### What load do you expect?');
    expect((await query('bob', 'artifacts.answersMarkdown', { id, linkId })).status).toBe(404);
  });

  test('deleting an artifact removes its links and answers', async () => {
    const { id, token } = await createForm();
    await publicRequest(`${token}/answers`, {
      method: 'PUT',
      body: { questionId: 'q1', answer: 'x' },
    });
    expect((await mutate('alice', 'artifacts.remove', { id })).status).toBe(200);
    expect((await publicRequest(token)).status).toBe(404);
    const left = t.db.all(sql`SELECT link_id FROM artifact_answers`);
    expect(left).toEqual([]);
  });
  test('a board is read by its owner and a viewer of its thread over tRPC, and by no one else', async () => {
    t.db.run(sql`DELETE FROM resource_grants`);
    seedProject(t.db, { id: 'bp1', userId: 'alice' });
    seedThread(t.db, { id: 'bt1', projectId: 'bp1', userId: 'alice' });
    const created = await boardService().create({
      userId: 'alice',
      threadId: 'bt1',
      projectId: 'bp1',
      title: 'Flow',
      blocks: parseBoardBlocks('[{"type":"markdown","markdown":"Hello"}]')._unsafeUnwrap(),
    });
    const id = created._unsafeUnwrap().board.id;

    const owner = await query('alice', 'artifacts.board', { id });
    expect(owner.status).toBe(200);
    expect(owner.body.result.data).toMatchObject({ id, threadId: 'bt1', version: 1 });
    expect((await query('bob', 'artifacts.board', { id })).status).toBe(404);

    seedResourceGrant(t.db, {
      subjectId: 'bob',
      resourceId: 'bt1',
      role: 'viewer',
      grantedBy: 'alice',
    });
    expect((await query('bob', 'artifacts.board', { id })).status).toBe(200);
    // A sharee reads the board, not the owner's artifacts.
    expect((await query('bob', 'artifacts.list', {})).body.result.data).toEqual([]);
    expect((await mutate('bob', 'artifacts.remove', { id })).status).toBe(404);
    expect((await mutate('alice', 'artifacts.createLink', { id })).status).toBe(400);
  });
});

/**
 * `factory.answerGate` and `factory.gates` port tests (openspec
 * factory-definition-and-measurement, task 4.5).
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import { okAsync } from 'neverthrow';

import { processFactoryEngine } from '../../services/factory/engine/index.js';
import { createFactoryGatesRepository } from '../../services/factory/gates/index.js';
import { createFactoryRunsRepository } from '../../services/factory/runs/index.js';
import { factoryPort } from '../../trpc/ports/factory.js';
import { createTestDb, seedProject } from '../helpers/test-db.js';

let runId = '';
let gateId = '';
/** The pull request's head as the host says it. */
let hostHead = '';
const github = spyOn(processFactoryEngine, 'github');

afterEach(() => {
  github.mockReset();
});

beforeEach(async () => {
  const testDb = createTestDb();
  const { setConnection } = await import('../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  seedProject(testDb.db, { id: 'p1', userId: 'alice' });
  const now = new Date().toISOString();
  testDb.db
    .insert(testDb.schema.factorySettings)
    .values({
      id: 'f1',
      projectId: 'p1',
      userId: 'alice',
      enabled: 1,
      createdAt: now,
      updatedAt: now,
    } as typeof testDb.schema.factorySettings.$inferInsert)
    .run();
  const runs = createFactoryRunsRepository();
  const run = (
    await runs.start({ factoryId: 'f1', issueNumber: 9, threadIds: [], state: 'waiting_human' })
  )._unsafeUnwrap();
  runId = run.id;
  await runs.update(runId, { prUrl: 'https://github.com/acme/app/pull/12' });
  hostHead = 'head1234567';
  github.mockReturnValue({
    resolveRepo: async () => ({ owner: 'acme', repo: 'app' }),
    pullRequests: { pullHead: () => okAsync({ sha: hostHead }) },
  } as never);

  const gates = createFactoryGatesRepository();
  const gate = (
    await gates.open({
      runId,
      stepId: 'confirm_db',
      message: 'Approve migration?',
      headSha: 'head1234567',
    })
  )._unsafeUnwrap();
  gateId = gate.id;
});

describe('factoryPort.answerGate', () => {
  test('approves an open gate for matching commit and refuses a second answer', async () => {
    const approved = (
      await factoryPort.answerGate('alice', {
        projectId: 'p1',
        runId,
        gateId,
        decision: 'approved',
        comment: 'ship it',
        expectedSha: 'head1234567',
      })
    )._unsafeUnwrap();

    expect(approved.state).toBe('approved');
    expect(approved.answeredBy).toBe('alice');
    expect(approved.comment).toBe('ship it');

    const second = await factoryPort.answerGate('alice', {
      projectId: 'p1',
      runId,
      gateId,
      decision: 'rejected',
      expectedSha: 'head1234567',
    });
    expect(second.isErr()).toBe(true);
    expect(second._unsafeUnwrapErr().status).toBe(409);
  });

  test('refuses to approve once the pull request moved, and shows the new commit', async () => {
    hostHead = 'pushed-later';
    const answer = await factoryPort.answerGate('alice', {
      projectId: 'p1',
      runId,
      gateId,
      decision: 'approved',
      expectedSha: 'head1234567',
    });
    expect(answer._unsafeUnwrapErr().status).toBe(409);
    const [gate] = (await factoryPort.gates('alice', 'p1', runId))._unsafeUnwrap();
    expect(gate).toMatchObject({ state: 'open', headSha: 'pushed-later' });
  });

  test('refuses when expectedSha does not match headSha and lists open gates', async () => {
    const moved = await factoryPort.answerGate('alice', {
      projectId: 'p1',
      runId,
      gateId,
      decision: 'approved',
      expectedSha: 'stale000000',
    });
    expect(moved.isErr()).toBe(true);
    expect(moved._unsafeUnwrapErr().status).toBe(409);

    const listed = (await factoryPort.gates('alice', 'p1', runId))._unsafeUnwrap();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.state).toBe('open');
  });
});

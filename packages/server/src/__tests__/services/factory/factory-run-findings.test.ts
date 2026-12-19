/**
 * The findings store (openspec project-orchestrator-tools, D8): every row of
 * its transition table on the real migrated test DB. Two claims of one finding
 * open one issue; only an open finding is dismissed; a failed or stale open
 * goes back to `open`; a run holds a bounded number of findings.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { MAX_FINDINGS_PER_RUN } from '@funny/shared/contracts/factory-findings';

import {
  createFactoryRunsRepository,
  createFindingsRepository,
  type FindingsRepository,
} from '../../../services/factory/runs/index.js';
import { createFactorySettingsService } from '../../../services/factory/settings/index.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

let findings: FindingsRepository;
let runId: string;
let factoryId: string;

beforeEach(async () => {
  const testDb = createTestDb();
  const { setConnection } = await import('../../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  seedProject(testDb.db, { id: 'p1', userId: 'alice' });
  const settings = createFactorySettingsService();
  (await settings.save('alice', 'p1', { enabled: false }))._unsafeUnwrap();
  factoryId = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
  const run = (
    await createFactoryRunsRepository().start({
      factoryId,
      issueNumber: 12,
      threadIds: ['t-impl'],
      state: 'working',
    })
  )._unsafeUnwrap();
  runId = run.id;
  findings = createFindingsRepository();
});

const report = (title = 'Flaky login e2e') =>
  findings.report({
    runId,
    factoryId,
    threadId: 't-impl',
    kind: 'flaky-test',
    title,
    detail: 'Fails 1 in 5 on CI.',
    paths: ['e2e/login.spec.ts'],
  });

describe('run findings', () => {
  test('a reported finding is open with its kind, title, detail and paths', async () => {
    const finding = (await report())._unsafeUnwrap();
    expect((await findings.listForRun(runId))._unsafeUnwrap()).toEqual([
      expect.objectContaining({
        id: finding.id,
        kind: 'flaky-test',
        title: 'Flaky login e2e',
        detail: 'Fails 1 in 5 on CI.',
        paths: ['e2e/login.spec.ts'],
        state: 'open',
        issueNumber: null,
      }),
    ]);
  });

  test(`the ${MAX_FINDINGS_PER_RUN + 1}th finding of a run is refused`, async () => {
    for (let i = 0; i < MAX_FINDINGS_PER_RUN; i++) (await report(`f${i}`))._unsafeUnwrap();
    const refused = await report('one more');
    expect(refused._unsafeUnwrapErr()).toMatchObject({ kind: 'limit' });
    expect((await findings.listForRun(runId))._unsafeUnwrap()).toHaveLength(MAX_FINDINGS_PER_RUN);
  });

  test('of two concurrent claims, one wins and the other sees the finding taken', async () => {
    const { id } = (await report())._unsafeUnwrap();
    const [a, b] = await Promise.all([findings.claim(id), findings.claim(id)]);
    const kinds = [a._unsafeUnwrap().kind, b._unsafeUnwrap().kind].sort();
    expect(kinds).toEqual(['lost', 'won']);
  });

  test('a settled claim keeps its number; a second settle writes nothing', async () => {
    const { id } = (await report())._unsafeUnwrap();
    await findings.claim(id);
    expect((await findings.settle(id, 91))._unsafeUnwrap()).toBe(true);
    expect((await findings.settle(id, 92))._unsafeUnwrap()).toBe(false);
    expect((await findings.get(id))._unsafeUnwrap()).toMatchObject({
      state: 'issue_opened',
      issueNumber: 91,
    });
    // An issue opened is final: it is not released, claimed or dismissed.
    expect((await findings.release(id))._unsafeUnwrap()).toBe(false);
    expect((await findings.claim(id))._unsafeUnwrap()).toMatchObject({ kind: 'lost' });
    expect((await findings.dismiss(id, 'dup', 'alice'))._unsafeUnwrap()).toBe(false);
  });

  test('a failed open goes back to open', async () => {
    const { id } = (await report())._unsafeUnwrap();
    await findings.claim(id);
    expect((await findings.release(id))._unsafeUnwrap()).toBe(true);
    expect((await findings.get(id))._unsafeUnwrap()).toMatchObject({
      state: 'open',
      claimedAt: null,
    });
  });

  test('a claim older than the limit with no number is released; a newer one is not', async () => {
    const { id } = (await report())._unsafeUnwrap();
    await findings.claim(id);
    expect((await findings.releaseStale('2000-01-01T00:00:00.000Z'))._unsafeUnwrap()).toBe(0);
    expect((await findings.releaseStale('2999-01-01T00:00:00.000Z'))._unsafeUnwrap()).toBe(1);
    expect((await findings.get(id))._unsafeUnwrap()?.state).toBe('open');
  });

  test('only an open finding is dismissed, with its reason', async () => {
    const { id } = (await report())._unsafeUnwrap();
    expect((await findings.dismiss(id, 'Already tracked in #40.', 'alice'))._unsafeUnwrap()).toBe(
      true,
    );
    expect((await findings.dismiss(id, 'again', 'alice'))._unsafeUnwrap()).toBe(false);
    expect((await findings.get(id))._unsafeUnwrap()).toMatchObject({
      state: 'dismissed',
      dismissReason: 'Already tracked in #40.',
    });
    // A dismissed finding opens no issue.
    expect((await findings.claim(id))._unsafeUnwrap()).toMatchObject({ kind: 'lost' });
  });
});

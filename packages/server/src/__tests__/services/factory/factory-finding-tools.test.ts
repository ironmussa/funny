/**
 * Who reports and dismisses a run's findings (openspec
 * project-orchestrator-tools, D8 and D10): only the thread implementing the
 * run reports, from its owner's runner or its own sandbox; a dismissal is a
 * control. Over the real migrated test DB.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { MAX_FINDINGS_PER_RUN } from '@funny/shared/contracts/factory-findings';
import { okAsync } from 'neverthrow';

import {
  createFindingTools,
  findingReportAccess,
} from '../../../services/factory/engine/factory-finding-tools.js';
import type { ToolThread } from '../../../services/factory/engine/index.js';
import {
  createFactoryRunsRepository,
  createFindingsRepository,
} from '../../../services/factory/runs/index.js';
import { createFactorySettingsService } from '../../../services/factory/settings/index.js';
import { OWN_LINEAGE } from '../../../services/thread-lineage.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

const implementer = (over: Partial<ToolThread> = {}): ToolThread => ({
  id: 't-impl',
  userId: 'alice',
  projectId: 'p1',
  isScratch: false,
  readOnly: false,
  runtime: 'local',
  source: 'factory',
  lineage: OWN_LINEAGE,
  ...over,
});

const run = { id: 'run-1', threadIds: ['t-impl'] };

describe('findingReportAccess', () => {
  test("the implementing thread reports, from its owner's runner or its own sandbox", () => {
    expect(
      findingReportAccess(implementer(), run, { runnerOwnerId: 'alice', sandboxThread: null }),
    ).toBeNull();
    expect(
      findingReportAccess(implementer({ runtime: 'sandbox' }), run, {
        runnerOwnerId: 'alice',
        sandboxThread: 't-impl',
      }),
    ).toBeNull();
  });

  const refusals: Array<[string, ToolThread, typeof run | null, string | null, string]> = [
    [
      'a role thread (read-only)',
      implementer({ id: 't-review', readOnly: true }),
      run,
      null,
      'alice',
    ],
    [
      'a thread no run implements',
      implementer({ id: 't-other', source: 'web' }),
      null,
      null,
      'alice',
    ],
    ['a factory thread of no run', implementer({ id: 't-x' }), null, null, 'alice'],
    ["another sandbox's runner", implementer(), run, 't-elsewhere', 'alice'],
    ["another user's runner", implementer(), run, null, 'bob'],
  ];
  for (const [name, thread, theRun, sandboxThread, owner] of refusals) {
    test(`${name} is refused`, () => {
      expect(
        findingReportAccess(thread, theRun, { runnerOwnerId: owner, sandboxThread }),
      ).not.toBeNull();
    });
  }
});

describe('finding tools', () => {
  let factoryId: string;
  let runId: string;
  let thread: ToolThread;
  let steerShared: boolean;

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
    runId = (
      await createFactoryRunsRepository().start({
        factoryId,
        issueNumber: 12,
        threadIds: ['t-impl'],
        state: 'working',
      })
    )._unsafeUnwrap().id;
    thread = implementer();
    steerShared = false;
  });

  const tools = () =>
    createFindingTools({
      loadThread: async (id) => (id === thread.id ? thread : null),
      hasSteerShare: async () => steerShared,
      sandboxThreadOfRunner: async () => null,
      canSteer: async () => true,
      factoryId: () => okAsync(factoryId),
      runs: createFactoryRunsRepository(),
      findings: createFindingsRepository(),
    });

  const request = (threadId: string) => ({ threadId, runnerId: 'r1', runnerOwnerId: 'alice' });
  const finding = { kind: 'bug', title: 'Null deref in parser', detail: '', paths: [] };

  test("the implementing thread's finding is recorded on its run", async () => {
    const reported = (await tools().report(request('t-impl'), finding))._unsafeUnwrap();
    expect(reported).toMatchObject({ runId, kind: 'bug', state: 'open' });
  });

  test('a kind outside the list is refused with the list', async () => {
    const refused = await tools().report(request('t-impl'), { ...finding, kind: 'idea' });
    expect(refused._unsafeUnwrapErr().message).toMatch(/kind/);
  });

  test(`the ${MAX_FINDINGS_PER_RUN + 1}th finding is refused, saying the limit`, async () => {
    for (let i = 0; i < MAX_FINDINGS_PER_RUN; i++) {
      (await tools().report(request('t-impl'), { ...finding, title: `f${i}` }))._unsafeUnwrap();
    }
    const refused = await tools().report(request('t-impl'), finding);
    expect(refused._unsafeUnwrapErr()).toMatchObject({ kind: 'refused' });
    expect(refused._unsafeUnwrapErr().message).toContain(String(MAX_FINDINGS_PER_RUN));
  });

  test("an orchestrator's thread dismisses an open finding; a steer-shared one may not", async () => {
    const { id } = (await tools().report(request('t-impl'), finding))._unsafeUnwrap();
    thread = implementer({ id: 't-orch', source: 'web' });
    steerShared = true;
    expect(
      (await tools().dismissByAgent(request('t-orch'), id, 'dup'))._unsafeUnwrapErr().message,
    ).toMatch(/shared for steering/);
    steerShared = false;
    const dismissed = (
      await tools().dismissByAgent(request('t-orch'), id, 'Tracked in #40')
    )._unsafeUnwrap();
    expect(dismissed).toMatchObject({ state: 'dismissed', dismissReason: 'Tracked in #40' });
    // The run is untouched: a finding never changes its run.
    const stored = (await createFactoryRunsRepository().get(runId))._unsafeUnwrap();
    expect(stored?.state).toBe('working');
  });

  test("a member dismisses only their own factory's finding", async () => {
    const { id } = (await tools().report(request('t-impl'), finding))._unsafeUnwrap();
    const other = createFindingTools({
      loadThread: async () => null,
      hasSteerShare: async () => false,
      sandboxThreadOfRunner: async () => null,
      canSteer: async () => true,
      factoryId: () => okAsync('another-factory'),
      runs: createFactoryRunsRepository(),
      findings: createFindingsRepository(),
    });
    expect((await other.dismissByMember('bob', 'p1', id, 'no'))._unsafeUnwrapErr().kind).toBe(
      'not-found',
    );
    expect(
      (await tools().dismissByMember('alice', 'p1', id, 'not worth it'))._unsafeUnwrap().state,
    ).toBe('dismissed');
  });
});

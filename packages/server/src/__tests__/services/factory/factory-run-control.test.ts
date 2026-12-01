/**
 * Run control through an explicit engine (openspec factory-admission-decision,
 * D8): hold, release and stop act on the GitHub port, the flows and the
 * factory's poll the engine gives, with no watcher started. Real test DB.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { err, okAsync } from 'neverthrow';

import { createFactoryRunControl } from '../../../services/factory/engine/factory-run-control.js';
import {
  processFactoryEngine,
  type FactoryEngine,
} from '../../../services/factory/engine/factory-watcher.js';
import type { FactoryGithubPort } from '../../../services/factory/github/index.js';
import {
  createFactoryRunsRepository,
  type FactoryRunView,
} from '../../../services/factory/runs/factory-runs.js';
import { createFactorySettingsService } from '../../../services/factory/settings/factory-settings.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

let testDb: ReturnType<typeof createTestDb>;

beforeEach(async () => {
  testDb = createTestDb();
  const { setConnection } = await import('../../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  seedProject(testDb.db, { id: 'p1', userId: 'alice' });
});

async function enableFactory(): Promise<string> {
  const settings = createFactorySettingsService();
  const saved = await settings.save('alice', 'p1', { enabled: true, mode: 'automatic' });
  if (saved.isErr()) throw new Error(saved.error.message);
  const id = await settings.factoryId('alice', 'p1');
  if (id.isErr() || !id.value) throw new Error('no factory id');
  return id.value;
}

async function seedRun(factoryId: string, state: FactoryRunView['state']): Promise<FactoryRunView> {
  return (
    await createFactoryRunsRepository().start({ factoryId, issueNumber: 7, threadIds: [], state })
  )._unsafeUnwrap();
}

/** An engine whose GitHub port records relabels, and which records its other calls. */
function fakeEngine() {
  const relabels: Array<{ issue: number; remove?: string; add?: string }> = [];
  const stopped: string[] = [];
  const poked: string[] = [];
  const github: Pick<FactoryGithubPort, 'relabelIssue'> = {
    relabelIssue: (_reader, issue, labels) => {
      relabels.push({ issue, ...labels });
      return okAsync(undefined);
    },
  };
  const engine: FactoryEngine = {
    // SAFETY: run control's hold and release call only `relabelIssue` on the port.
    github: () => github as FactoryGithubPort,
    runnerPorts: () => null,
    browserEvents: () => undefined,
    stopFlow: (runId) => {
      stopped.push(runId);
    },
    poke: async (factoryId) => {
      poked.push(factoryId);
    },
    splitParked: async () => err('not in this test'),
    checkTarget: async () => ({ mode: 'worktree', repo: 'o/r' }),
  };
  return { engine, relabels, stopped, poked };
}

describe('run control with an explicit engine', () => {
  test('hold swaps the label for on-hold, and release swaps them back', async () => {
    const factoryId = await enableFactory();
    const run = await seedRun(factoryId, 'failed');
    const { engine, relabels } = fakeEngine();
    const control = createFactoryRunControl(createFactoryRunsRepository(), engine);

    const held = await control.hold('alice', factoryId, run.id, 'blocked upstream');
    expect(held._unsafeUnwrap()).toMatchObject({ state: 'on_hold' });
    expect(relabels).toEqual([{ issue: 7, remove: 'ready-for-agent', add: 'on-hold' }]);

    const released = await control.release(factoryId, run.id);
    expect(released.isOk()).toBe(true);
    expect(relabels.at(-1)).toEqual({ issue: 7, remove: 'on-hold', add: 'ready-for-agent' });
  });

  test("stop ends the run's flow through the engine", async () => {
    const factoryId = await enableFactory();
    const run = await seedRun(factoryId, 'working');
    const { engine, stopped } = fakeEngine();
    const control = createFactoryRunControl(createFactoryRunsRepository(), engine);

    const result = await control.stop('alice', factoryId, run.id);
    expect(result.isOk()).toBe(true);
    expect(stopped).toEqual([run.id]);
  });

  test('a retry pokes the factory through the engine', async () => {
    const factoryId = await enableFactory();
    const run = await seedRun(factoryId, 'failed');
    const { engine, poked } = fakeEngine();
    const control = createFactoryRunControl(createFactoryRunsRepository(), engine);

    const retried = await control.retry(factoryId, run.id);
    expect(retried.isOk()).toBe(true);
    expect(poked).toEqual([factoryId]);
  });

  test("with no watcher running, the process's engine answers as not running", async () => {
    expect(processFactoryEngine.github()).toBeNull();
    expect(processFactoryEngine.runnerPorts()).toBeNull();
    expect(processFactoryEngine.browserEvents()).toBeUndefined();
    expect(await processFactoryEngine.checkTarget({} as never)).toBeNull();
    expect((await processFactoryEngine.splitParked({} as never)).isErr()).toBe(true);
  });

  test('a hold with no watcher running holds the run and leaves the labels alone', async () => {
    const factoryId = await enableFactory();
    const run = await seedRun(factoryId, 'failed');
    const control = createFactoryRunControl(createFactoryRunsRepository(), processFactoryEngine);

    const held = await control.hold('alice', factoryId, run.id, 'why');
    expect(held._unsafeUnwrap()).toMatchObject({ state: 'on_hold' });
  });
});

import type { NewWorkflowRun } from '../../../services/workflow-runs/run-store.js';
import { createTestDb, seedProject, seedThread } from '../../helpers/test-db.js';

/** A fresh database with alice's project `p1` and her threads `t1` and `t2`. */
export async function installRunDb() {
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
  for (const id of ['t1', 't2']) {
    seedThread(testDb.db, { id, projectId: 'p1', userId: 'alice' });
  }
  return testDb.db;
}

export function newRun(id: string, patch: Partial<NewWorkflowRun> = {}): NewWorkflowRun {
  return {
    id,
    userId: 'alice',
    projectId: 'p1',
    threadId: 't1',
    workflowName: 'w',
    definition: '{}',
    digest: 'd',
    inputs: '{}',
    source: 'manual',
    createdAt: 1,
    ...patch,
  };
}

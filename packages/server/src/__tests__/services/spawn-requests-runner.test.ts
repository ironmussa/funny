/**
 * The runner a spawn request's card names is the one that would run it: the
 * one stored for the project, online or not, and none when it must be chosen
 * (project-runner-binding). The process's own service on a migrated SQLite.
 */
import { beforeEach, expect, test } from 'bun:test';

import { setConnection } from '../../db/index.js';
import { removeRunner } from '../../services/runner-manager.js';
import {
  resetRunnerScopeCache,
  setDefaultRunner,
  setProjectRunner,
} from '../../services/runner-scope.js';
import { spawnRequests } from '../../services/spawn-requests/index.js';
import { createTestDb, seedProject, seedRunner, seedThread } from '../helpers/test-db.js';

async function runnerOnCard(): Promise<string | null> {
  const id = (
    await spawnRequests.create({
      threadId: 't1',
      ownerId: 'alice',
      projectId: 'px',
      title: 'Summary',
      prompt: 'Add a summary',
      mode: 'local',
      model: '',
    })
  )._unsafeUnwrap();
  return (await spawnRequests.get('alice', 't1', id))._unsafeUnwrap().runnerName;
}

beforeEach(async () => {
  const { db, schema, sqlite } = createTestDb();
  setConnection({ db, schema, sqlite, mode: 'sqlite', close: async () => sqlite.close() });
  resetRunnerScopeCache();
  seedProject(db, { id: 'pa', userId: 'alice', path: '/a' });
  seedProject(db, { id: 'px', userId: 'alice', path: '/x' });
  seedThread(db, { id: 't1', projectId: 'pa', userId: 'alice' });
  for (const [id, status] of [
    ['laptop', 'online'],
    ['workstation', 'offline'],
  ]) {
    seedRunner(db, { id, name: id, userId: 'alice', role: 'general', token: `tok-${id}`, status });
  }
  await setDefaultRunner('alice', 'laptop');
});

test('names the runner of the project, also while it is offline', async () => {
  await setProjectRunner('px', 'alice', 'workstation');
  expect(await runnerOnCard()).toBe('workstation');
});

test('names the default runner for a project with none stored', async () => {
  expect(await runnerOnCard()).toBe('laptop');
});

test('names no runner when the one of the project was removed', async () => {
  await setProjectRunner('px', 'alice', 'workstation');
  await removeRunner('workstation');
  expect(await runnerOnCard()).toBeNull();
});

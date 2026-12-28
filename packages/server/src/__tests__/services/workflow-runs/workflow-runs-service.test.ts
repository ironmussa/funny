/** The process's workflow runs over the real threads port, with no runner connected. */
import { afterEach, beforeEach, expect, test } from 'bun:test';

import { repos } from '../../../db/repos.js';
import { toThread } from '../../../lib/thread-response.js';
import { deleteThreadFromServer } from '../../../services/thread-deletion.js';
import { startWorkflowRuns, stopWorkflowRuns } from '../../../services/workflow-runs/index.js';
import { getRun, insertRun } from '../../../services/workflow-runs/run-store.js';
import { createThreadsPort } from '../../../trpc/ports/threads.js';
import { seedUser } from '../../helpers/test-db.js';
import { runOf, until } from './driver-harness.js';
import { installRunDb } from './run-fixtures.js';

const YAML = `
name: w
nodes:
  - id: check
    run_command: { command: "make check" }
`;
const nowhere = async () => {};
const browserEvents = {
  publish: nowhere,
  toUser: nowhere,
  toAll: nowhere,
  toThreadStream: nowhere,
  toThreadPresence: nowhere,
  joinThread: nowhere,
  leaveThread: nowhere,
};
const background: Array<Promise<void>> = [];
const threads = createThreadsPort(undefined, { background: (task) => background.push(task()) });

beforeEach(async () => {
  seedUser(await installRunDb(), 'alice');
  // Left by a server that is gone.
  await insertRun(runOf('r1', YAML), { owner: 'gone', expiresAt: 1 });
  startWorkflowRuns({
    ports: {
      requests: { request: async () => Promise.reject(new Error('no runner')) },
    } as never,
    browserEvents: browserEvents as never,
    lifecycle: threads,
  });
  await until(async () => (await getRun('r1'))?.waitReason === 'runner', 'the take-over');
});
afterEach(stopWorkflowRuns);

test('a started server takes the runs another one left, and lets go when it stops', async () => {
  await stopWorkflowRuns();
  expect(await getRun('r1')).toMatchObject({ status: 'running', leaseOwner: null });
});

test('archiving the thread cancels its run', async () => {
  const thread = toThread((await repos.threads().getThread('t1'))!);
  await threads.update('alice', thread, { archived: true });
  await Promise.all(background);
  expect((await getRun('r1'))?.status).toBe('cancelled');
});

test('deleting the thread ends its run and takes it along', async () => {
  await deleteThreadFromServer('t1');
  expect(await getRun('r1')).toBeUndefined();
});

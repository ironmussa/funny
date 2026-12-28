import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { createMemoryConcurrencyGate, type SlotRequest } from '@funny/pipelines';

import { NO_ACCESS } from '../../../services/workflow-runs/run-driver.js';
import { getRun, insertRun } from '../../../services/workflow-runs/run-store.js';
import { answer, ended, executionsOf, runHarness, runOf, until } from './driver-harness.js';

type Harness = Awaited<ReturnType<typeof runHarness>>;
let h: Harness;
beforeEach(async () => {
  h = await runHarness();
});
afterEach(() => h.close());

const AGENT = `
name: w
nodes:
  - id: write
    spawn_agent: { prompt: "Write {{prompt}}" }
  - id: check
    depends_on: [write]
    run_command: { command: "make check" }
`;

const threadsCreated = () => h.runner.created.map(({ id }) => String(id));

describe('the lease of a run', () => {
  test('a second server takes a run whose driver stopped renewing, and the first one lets go', async () => {
    let time = Date.now();
    // It renews never, as a process that hangs.
    const hung = h.server('s1', { now: () => time, renewMs: 60_000 });
    await hung.start(runOf('r1', AGENT));
    await until(() => h.runner.created.length === 1);

    const other = h.server('s2', { now: () => time });
    await other.sweep();
    expect((await getRun('r1'))?.leaseOwner).toBe('s1');

    time += 2 * 60_000 + 1;
    await other.sweep();
    expect((await getRun('r1'))?.leaseOwner).toBe('s2');
    await answer(threadsCreated()[0]!, 'done');
    await ended('r1');
    await hung.settled('r1');

    expect((await getRun('r1'))?.status).toBe('completed');
    expect(h.runner.created).toHaveLength(1);
    expect(h.runner.startedActions).toHaveLength(1);
    expect(h.runner.stopped).toEqual([]);
  });

  test('two servers that sweep at once: one drives the run', async () => {
    await insertRun(runOf('r1', AGENT), { owner: 'gone', expiresAt: 1 });
    await Promise.all([h.server('s1').sweep(), h.server('s2').sweep()]);
    await until(() => h.runner.created.length > 0);
    await answer(threadsCreated()[0]!, 'done');
    await ended('r1');
    expect(h.runner.created).toHaveLength(1);
    expect(h.runner.startedActions).toHaveLength(1);
  });

  test('a driver that finds its run ended elsewhere stops its agent', async () => {
    const driver = h.server('s1', { renewMs: 5 });
    await driver.start(runOf('r1', AGENT));
    await until(() => h.runner.created.length === 1);
    // Another server answers the cancel: it stops what the journal names, too.
    expect(await h.server('s2').cancel((await getRun('r1'))!)).toBe(true);
    await driver.settled('r1');
    expect((await getRun('r1'))?.status).toBe('cancelled');
    expect(h.runner.stopped).toContain(threadsCreated()[0]!);
  });
});

test('a run whose owner lost the project ends instead of going on, and its agent stops', async () => {
  const before = h.server('s1');
  await before.start(runOf('r1', AGENT));
  await until(() => h.runner.created.length === 1);
  await before.stop();

  await h.server('s2', { mayStartWork: async () => false }).sweep();
  expect(await getRun('r1')).toMatchObject({ status: 'failed', error: NO_ACCESS });
  await until(() => h.runner.stopped.length === 1);
  expect(h.runner.stopped).toEqual(threadsCreated());
});

test('concurrency groups of two owners are two groups', async () => {
  const groups: string[] = [];
  const free = createMemoryConcurrencyGate();
  const gate = {
    acquire: (request: SlotRequest) => {
      groups.push(request.group);
      return free.acquire(request);
    },
  };
  const yaml = `
name: w
nodes:
  - id: check
    concurrency: { group: deploy, limit: 1 }
    run_command: { command: "make deploy" }
`;
  const driver = h.server('s1', { gate });
  await driver.start(runOf('r1', yaml));
  await ended('r1');
  await driver.start({ ...runOf('r2', yaml), userId: 'bob', threadId: 't2' });
  await ended('r2');
  expect(groups).toEqual(['workflow-run:p1:alice:deploy', 'workflow-run:p1:bob:deploy']);
});

test('the steps of a called workflow are stored under the run, and its agent is not repeated', async () => {
  const caller = `
name: w
nodes:
  - id: call
    pipeline: { name: inner }
  - id: after
    depends_on: [call]
    run_command: { command: "make check" }
`;
  const inner = `
name: inner
nodes:
  - id: write
    spawn_agent: { prompt: "Inner" }
`;
  const before = h.server('s1');
  await before.start(runOf('r1', caller, { inner }));
  await until(() => h.runner.created.length === 1);
  await before.stop();
  await h.server('s2').sweep();
  await answer(threadsCreated()[0]!, 'done');
  await ended('r1');
  expect((await getRun('r1'))?.status).toBe('completed');
  expect(h.runner.created).toHaveLength(1);
  const nodes = new Set((await executionsOf('r1')).map(({ nodeId }) => nodeId));
  expect(nodes).toEqual(new Set(['call', 'call/1/write', 'after']));
});

test('the browser hears of each step after it is stored, and of the end', async () => {
  h.runner.agent = (threadId) => answer(threadId, 'done');
  await h.server('s1').start(runOf('r1', AGENT));
  await ended('r1');
  await until(() => h.events.at(-1)?.type === 'workflow:run_changed');
  const states = h.events
    .filter(({ type }) => type === 'workflow:node_state')
    .map(({ data }) => data as { nodeId: string; status: string })
    .map(({ nodeId, status }) => `${nodeId} ${status}`);
  expect([...new Set(states)]).toEqual([
    'write running',
    'write completed',
    'check running',
    'check completed',
  ]);
});

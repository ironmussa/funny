import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { getApproval, openApprovalsOf } from '../../../services/workflow-runs/approval-store.js';
import { createRunControl } from '../../../services/workflow-runs/run-control.js';
import type { RunDriver } from '../../../services/workflow-runs/run-driver.js';
import { getRun } from '../../../services/workflow-runs/run-store.js';
import { answer, ended, runHarness, runOf, until } from './driver-harness.js';

type Harness = Awaited<ReturnType<typeof runHarness>>;
let h: Harness;
beforeEach(async () => {
  h = await runHarness();
  h.runner.agent = (threadId) => answer(threadId, 'done');
});
afterEach(() => h.close());

const gate = (extra = '') => `
name: w
nodes:
  - id: confirm
    approval: { message: "Ship {{prompt}}?"${extra} }
  - id: ship
    depends_on: [confirm]
    run_command: { command: "make ship" }
`;

const controlOf = (driver: RunDriver, now?: () => number) =>
  createRunControl({ driver, runner: h.runner.gateway, mayStartWork: async () => true, now });

async function asked(count = 1) {
  await until(async () => (await openApprovalsOf('alice')).length === count, 'the question');
  return (await openApprovalsOf('alice'))[0]!;
}

async function reply(
  driver: RunDriver,
  decision: 'approved' | 'rejected',
  text?: string,
  now?: () => number,
) {
  const { id } = await asked();
  const run = (await getRun('r1'))!;
  return controlOf(driver, now).answer(run, { approvalId: id, decision, text });
}

test('the run asks its owner, shows it, and goes on with the steps after the approval', async () => {
  const driver = h.server('s1');
  await driver.start(runOf('r1', gate()));
  expect(await asked()).toMatchObject({
    runId: 'r1',
    threadId: 't1',
    nodeId: 'confirm',
    message: 'Ship do it?',
  });
  expect(h.events).toContainEqual({
    type: 'workflow:node_state',
    threadId: 't1',
    data: expect.objectContaining({ nodeId: 'confirm', status: 'waiting_approval' }),
  });
  expect(h.runner.startedActions).toEqual([]);
  expect((await reply(driver, 'approved')).isOk()).toBe(true);
  await ended('r1');
  expect((await getRun('r1'))?.status).toBe('completed');
  expect(await openApprovalsOf('alice')).toEqual([]);
});

test('a question stays the same across restarts, and is answered between them', async () => {
  const before = h.server('s1');
  await before.start(runOf('r1', gate()));
  const { id } = await asked();
  await before.stop();
  const middle = h.server('s2');
  await middle.sweep();
  await until(async () => (await getRun('r1'))?.leaseOwner === 's2');
  await Bun.sleep(20);
  expect((await asked()).id).toBe(id);
  await middle.stop();

  // No server drives it: the answer waits for the next one.
  expect((await reply(middle, 'approved')).isOk()).toBe(true);
  await h.server('s3').sweep();
  await ended('r1');
  expect((await getRun('r1'))?.status).toBe('completed');
});

test('a second answer is refused saying how it was answered', async () => {
  const driver = h.server('s1');
  await driver.start(runOf('r1', gate()));
  const { id } = await asked();
  const run = (await getRun('r1'))!;
  const control = controlOf(driver);
  expect((await control.answer(run, { approvalId: id, decision: 'approved' })).isOk()).toBe(true);
  const second = await control.answer(run, { approvalId: id, decision: 'rejected' });
  expect(second._unsafeUnwrapErr()).toMatchObject({
    status: 409,
    message: 'This was already approved.',
  });
  await ended('r1');
  expect((await getRun('r1'))?.status).toBe('completed');
});

test('an approval of another run is not found', async () => {
  const driver = h.server('s1');
  await driver.start(runOf('r1', gate()));
  const { id } = await asked();
  const other = { ...(await getRun('r1'))!, id: 'r2' };
  const result = await controlOf(driver).answer(other, { approvalId: id, decision: 'approved' });
  expect(result._unsafeUnwrapErr().status).toBe(404);
});

test('a deadline that passes fails the step, also while no server runs', async () => {
  let time = Date.now();
  const now = () => time;
  const before = h.server('s1', { now });
  await before.start(runOf('r1', gate(', timeout_ms: 60000')));
  const { id } = await asked();
  await before.stop();
  time += 60_001;
  const late = await reply(before, 'approved', undefined, now);
  expect(late._unsafeUnwrapErr().message).toContain('time to answer');
  await h.server('s2', { now }).sweep();
  await ended('r1');
  expect((await getApproval(id))?.status).toBe('expired');
  expect((await getRun('r1'))?.error).toContain('timed out');
});

test('cancelling closes the question', async () => {
  const driver = h.server('s1');
  await driver.start(runOf('r1', gate()));
  const { id } = await asked();
  await controlOf(driver).cancel((await getRun('r1'))!);
  expect((await getApproval(id))?.status).toBe('closed');
  const late = await controlOf(driver).answer((await getRun('r1'))!, {
    approvalId: id,
    decision: 'approved',
  });
  expect(late._unsafeUnwrapErr()).toMatchObject({ status: 409 });
  await driver.settled('r1');
  expect((await getRun('r1'))?.status).toBe('cancelled');
});

test('a branch that fails closes the question of another one, and a resumed run asks again', async () => {
  const yaml = `
name: w
nodes:
  - id: confirm
    approval: { message: "Go on?" }
  - id: check
    run_command: { command: "make check" }
`;
  h.runner.onStep = () => undefined;
  const driver = h.server('s1');
  await driver.start(runOf('r1', yaml));
  const first = await asked();
  await until(() => h.runner.steps.size === 1);
  for (const step of h.runner.steps.values()) {
    step.answer = { state: 'done', result: { ok: false, error: 'red' } };
  }
  await ended('r1');
  await driver.settled('r1');
  expect((await getApproval(first.id))?.status).toBe('closed');

  h.runner.onStep = () => ({ state: 'done', result: { ok: true } });
  await driver.resume('r1');
  expect((await asked()).id).not.toBe(first.id);
  await reply(driver, 'approved');
  await ended('r1');
  expect((await getRun('r1'))?.status).toBe('completed');
});

describe('a rejection', () => {
  test('ends the run with its reason', async () => {
    const driver = h.server('s1');
    await driver.start(runOf('r1', gate()));
    await reply(driver, 'rejected', 'Not on a Friday');
    await ended('r1');
    expect(await getRun('r1')).toMatchObject({ status: 'failed' });
    expect((await getRun('r1'))?.error).toContain('Not on a Friday');
    expect(h.runner.startedActions).toEqual([]);
  });

  test('first gives its reason to the on_reject agent, which a restart does not repeat', async () => {
    h.runner.agent = () => {};
    const before = h.server('s1');
    await before.start(runOf('r1', gate(', on_reject: { prompt: "Undo it" }')));
    await reply(before, 'rejected', 'The name is wrong');
    await until(() => h.runner.created.length === 1);
    expect(h.runner.created[0]!.prompt).toContain('Undo it');
    expect(h.runner.created[0]!.prompt).toContain('The name is wrong');
    expect((await getRun('r1'))?.status).toBe('running');
    await before.stop();

    await h.server('s2').sweep();
    await answer(String(h.runner.created[0]!.id), 'undone');
    await ended('r1');
    expect(h.runner.created).toHaveLength(1);
    expect((await getRun('r1'))?.error).toContain('The name is wrong');
  });
});

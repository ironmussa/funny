import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { eq } from 'drizzle-orm';

import { db, dbGet } from '../../../db/index.js';
import { threads } from '../../../db/schema.js';
import { createRunControl, type RunThread } from '../../../services/workflow-runs/run-control.js';
import { getRun, listRuns } from '../../../services/workflow-runs/run-store.js';
import { answer, bundleOf, ended, runHarness, until } from './driver-harness.js';

const YAML = `
name: w
inputs:
  level: { type: number, default: 1 }
  target: { type: string, required: true }
nodes:
  - id: check
    run_command: { command: "make {{target}} {{level}}" }
  - id: write
    depends_on: [check]
    spawn_agent: { prompt: "{{prompt}}" }
`;

type Harness = Awaited<ReturnType<typeof runHarness>>;
let h: Harness;
let driver: ReturnType<Harness['server']>;
let mayWork: boolean;
let control: ReturnType<typeof createRunControl>;

beforeEach(async () => {
  h = await runHarness();
  mayWork = true;
  h.runner.bundle = bundleOf({ w: YAML }).bundle;
  driver = h.server('s1');
  control = createRunControl({
    driver,
    runner: h.runner.gateway,
    mayStartWork: async () => mayWork,
  });
});
afterEach(() => h.close());

const thread = async (patch: Partial<RunThread> = {}): Promise<RunThread> => ({
  ...(await dbGet<RunThread>(db.select().from(threads).where(eq(threads.id, 't1'))))!,
  ...patch,
});
const { digest } = bundleOf({ w: YAML });
const REQUEST = { name: 'w', digest, prompt: 'Do it', inputs: { target: 'test' } };

async function started(): Promise<string> {
  const result = (await control.start(await thread(), REQUEST))._unsafeUnwrap();
  if (result.state !== 'started') throw new Error(result.state);
  return result.runId;
}

describe('starting', () => {
  test('stores the run with its definition and inputs, and drives it', async () => {
    h.runner.agent = (threadId) => answer(threadId, 'done');
    const runId = await started();
    await ended(runId);
    expect(await getRun(runId)).toMatchObject({ status: 'completed', digest, threadId: 't1' });
    expect(h.runner.startedActions).toMatchObject([{ command: 'make test 1' }]);
    expect(h.runner.created[0]).toMatchObject({ prompt: 'Do it' });
  });

  test.each([
    ['an archived thread', { archived: 1 }, 'archived'],
    ['a read-only thread', { readOnly: 1 }, 'read-only'],
    ['an external session', { provider: 'external' }, 'external'],
    ['a scratch thread', { isScratch: 1 }, 'scratch'],
    ['a sandbox thread', { runtime: 'sandbox' }, 'sandbox'],
  ] satisfies Array<[string, Partial<RunThread>, string]>)(
    'is refused on %s',
    async (_name, patch, reason) => {
      const refusal = (await control.start(await thread(patch), REQUEST))._unsafeUnwrapErr();
      expect(refusal.status).toBe(400);
      expect(refusal.message).toContain(reason);
      expect(await listRuns('p1', 'alice')).toEqual([]);
    },
  );

  test.each([
    ['a definition its owner did not see', { digest: 'other' }, 409, 'own version'],
    ['a missing input', { inputs: {} }, 400, '"target" is required'],
    ['an unknown input', { inputs: { target: 'a', nope: 1 } }, 400, 'unknown input "nope"'],
    ['an input of another type', { inputs: { target: 'a', level: 'x' } }, 400, 'must be number'],
  ])('is refused with %s', async (_name, patch, status, reason) => {
    const result = await control.start(await thread(), { ...REQUEST, ...patch });
    expect(result._unsafeUnwrapErr()).toMatchObject({ status });
    expect(result._unsafeUnwrapErr().message).toContain(reason);
    expect(await listRuns('p1', 'alice')).toEqual([]);
  });

  test('is refused without access, without a runner and with a factory step', async () => {
    mayWork = false;
    expect((await control.start(await thread(), REQUEST))._unsafeUnwrapErr().status).toBe(403);
    mayWork = true;

    const { readBundle } = h.runner.gateway;
    for (const [kind, status] of [
      ['away', 502],
      ['refused', 400],
    ] as const) {
      h.runner.gateway.readBundle = async () => {
        const { err } = await import('neverthrow');
        return err({ kind, message: 'too old' });
      };
      expect((await control.start(await thread(), REQUEST))._unsafeUnwrapErr().status).toBe(status);
    }
    h.runner.gateway.readBundle = readBundle;

    const factory = bundleOf({ w: 'name: w\nnodes:\n  - id: land\n    merge: {}\n' });
    h.runner.bundle = factory.bundle;
    const refused = await control.start(await thread(), { name: 'w', digest: factory.digest });
    expect(refused._unsafeUnwrapErr().message).toContain('only in the issue factory');
    expect(await listRuns('p1', 'alice')).toEqual([]);
  });

  test('a thread whose worktree is being made is asked again later', async () => {
    h.runner.bundle = undefined;
    const result = await control.start(await thread(), REQUEST);
    expect(result._unsafeUnwrap()).toEqual({ state: 'preparing' });
    expect(await listRuns('p1', 'alice')).toEqual([]);
  });

  test('a thread has one working run', async () => {
    const first = await started();
    const second = await control.start(await thread(), REQUEST);
    expect(second._unsafeUnwrapErr()).toMatchObject({ status: 409, code: 'workflow-run-working' });
    expect((await listRuns('p1', 'alice')).map(({ id }) => id)).toEqual([first]);
  });
});

describe('cancelling and resuming', () => {
  test('cancel stops the agent at work and leaves the run cancelled', async () => {
    const runId = await started();
    await until(() => h.runner.created.length === 1);
    expect((await control.cancel((await getRun(runId))!)).isOk()).toBe(true);
    await driver.settled(runId);
    expect((await getRun(runId))?.status).toBe('cancelled');
    expect(h.runner.stopped).toEqual([String(h.runner.created[0]!.id)]);
    const again = await control.cancel((await getRun(runId))!);
    expect(again._unsafeUnwrapErr().status).toBe(409);
    const resumed = await control.resume((await getRun(runId))!, await thread());
    expect(resumed._unsafeUnwrapErr().status).toBe(409);
  });

  test('cancel against a run that finishes leaves one end', async () => {
    const runId = await started();
    await until(() => h.runner.created.length === 1);
    const run = (await getRun(runId))!;
    const [, cancelled] = await Promise.all([
      answer(String(h.runner.created[0]!.id), 'done'),
      control.cancel(run),
    ]);
    await driver.settled(runId);
    const { status } = (await getRun(runId))!;
    expect(status).toBe(cancelled.isOk() ? 'cancelled' : 'completed');
    const ends = h.events.filter(({ type }) => type === 'workflow:run_changed');
    expect(ends).toHaveLength(2);
  });

  test('resume keeps the finished steps and repeats the failed one', async () => {
    h.runner.agent = (threadId) => void h.runner.gateway.stopThread('alice', threadId);
    const runId = await started();
    await ended(runId);
    await driver.settled(runId);
    h.runner.agent = (threadId) => answer(threadId, 'done');
    expect((await control.resume((await getRun(runId))!, await thread())).isOk()).toBe(true);
    await ended(runId);
    expect((await getRun(runId))?.status).toBe('completed');
    expect(h.runner.startedActions).toHaveLength(1);
    expect(h.runner.created).toHaveLength(2);
  });

  test('resume is refused without access and while another run works', async () => {
    h.runner.agent = (threadId) => void h.runner.gateway.stopThread('alice', threadId);
    const runId = await started();
    await ended(runId);
    await driver.settled(runId);
    const failed = (await getRun(runId))!;
    mayWork = false;
    expect((await control.resume(failed, await thread()))._unsafeUnwrapErr().status).toBe(403);
    mayWork = true;
    h.runner.agent = () => {};
    await started();
    const refused = await control.resume(failed, await thread());
    expect(refused._unsafeUnwrapErr()).toMatchObject({ status: 409, code: 'workflow-run-working' });
  });
});

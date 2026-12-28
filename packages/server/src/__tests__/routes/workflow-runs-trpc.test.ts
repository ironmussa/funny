/**
 * The `workflowRuns` tRPC procedures (openspec durable-workflow-runs, D10): a
 * run is its thread owner's only, and reads back from what is stored.
 */
import { mockCoreGitRepoChecks } from '../helpers/module-mocks.js';

process.env.RUNNER_AUTH_SECRET = 'test-secret';

mockCoreGitRepoChecks();

import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';

import type { WorkflowRunDetail, WorkflowRunSummary } from '@funny/shared/contracts/workflow-runs';
import type { JsonObject } from '@funny/shared/json';
import { ok } from 'neverthrow';

import { startWorkflowRuns, stopWorkflowRuns } from '../../services/workflow-runs/index.js';
import { getRun, insertRun } from '../../services/workflow-runs/run-store.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { seedProject, seedProjectMember, seedThread, seedUser } from '../helpers/test-db.js';
import { answer, runHarnessOver, runOf, until } from '../services/workflow-runs/driver-harness.js';

const CALLED = `
name: inner
nodes:
  - id: write
    spawn_agent: { prompt: "Inner" }
`;
const CALLER = `
name: w
nodes:
  - id: call
    pipeline: { name: inner }
  - id: confirm
    depends_on: [call]
    approval: { message: "Ship it?" }
  - id: ship
    depends_on: [confirm]
    run_command: { command: "make ship" }
`;

describe('workflowRuns over tRPC', () => {
  let t: TestApp;
  let h: ReturnType<typeof runHarnessOver>;

  const send = async (userId: string, path: string, init: RequestInit) => {
    const res = await t.app.request(`/api/trpc/workflowRuns.${path}`, {
      ...init,
      headers: { 'X-Test-User-Id': userId, 'Content-Type': 'application/json' },
    });
    const body = await res.json();
    return { status: res.status, data: body.result?.data, error: body.error };
  };
  const query = (userId: string, path: string, input?: JsonObject) =>
    send(userId, input ? `${path}?input=${encodeURIComponent(JSON.stringify(input))}` : path, {});
  const mutate = (userId: string, path: string, input: JsonObject) =>
    send(userId, path, { method: 'POST', body: JSON.stringify(input) });

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(() => {
    t.cleanup();
    for (const id of ['alice', 'bob']) seedUser(t.db, id);
    seedProject(t.db, { id: 'p1', userId: 'alice' });
    seedProjectMember(t.db, { projectId: 'p1', userId: 'bob' });
    seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'alice', title: 'The thread' });
    h = runHarnessOver(t.db);
    h.runner.agent = (threadId) => answer(threadId, 'written');
  });

  afterEach(async () => {
    await stopWorkflowRuns();
    await h.close();
  });

  /** The runs of the process, over the runner of the harness. */
  const serve = () =>
    startWorkflowRuns({
      runner: h.runner.gateway,
      toBrowser: () => {},
      lifecycle: h.lifecycle,
    });

  async function askedRun() {
    await h.server('s1').start(runOf('r1', CALLER, { inner: CALLED }));
    await until(async () => (await query('alice', 'approvals')).data.length === 1, 'the question');
    await h.close();
    serve();
  }

  test('the owner reads the run with its steps, those of a called workflow below it', async () => {
    await askedRun();
    const [listed] = (await query('alice', 'list', { projectId: 'p1' }))
      .data as WorkflowRunSummary[];
    expect(listed).toMatchObject({
      id: 'r1',
      threadTitle: 'The thread',
      status: 'running',
      approvals: [{ message: 'Ship it?', nodeId: 'confirm', threadId: 't1' }],
    });

    const { data } = await query('alice', 'get', { id: 'r1' });
    const steps = (data as WorkflowRunDetail).steps.map(
      ({ id, depth, status, action }) => `${depth} ${id} ${action} ${status}`,
    );
    expect(steps).toEqual([
      '0 call pipeline completed',
      '1 call/1/write spawn_agent completed',
      '0 confirm approval waiting_approval',
      '0 ship run_command pending',
    ]);
    expect((data as WorkflowRunDetail).steps[1]).toMatchObject({
      name: 'write',
      output: 'written',
      threadIds: [String(h.runner.created[0]!.id)],
    });
    // Another server took the run meanwhile: the step counts from its first start.
    const { steps: read, approvals } = data as WorkflowRunDetail;
    expect(read[2]!.startedAt).toBeLessThanOrEqual(approvals[0]!.createdAt);
    expect(JSON.stringify(data)).not.toContain('make ship');
  });

  test('another member of the project finds nothing, in every procedure', async () => {
    await askedRun();
    const { data: asked } = await query('alice', 'approvals');
    expect((await query('bob', 'list', { projectId: 'p1' })).data).toEqual([]);
    expect((await query('bob', 'approvals')).data).toEqual([]);
    expect((await query('bob', 'get', { id: 'r1' })).status).toBe(404);
    for (const [path, input] of [
      ['cancel', { id: 'r1' }],
      ['resume', { id: 'r1' }],
      ['answer', { id: 'r1', approvalId: asked[0].id, decision: 'approved' }],
      ['start', { id: 't1', name: 'w', digest: 'd' }],
    ] as const) {
      expect((await mutate('bob', path, input)).status).toBe(404);
    }
    expect((await query('stranger', 'list', { projectId: 'p1' })).status).toBe(404);
    expect((await getRun('r1'))?.status).toBe('running');
  });

  test('an answer goes on with the run, and a second one says what the first was', async () => {
    await askedRun();
    const [{ id: approvalId }] = (await query('alice', 'approvals')).data;
    const reply = { id: 'r1', approvalId, decision: 'approved' };
    expect((await mutate('alice', 'answer', reply)).status).toBe(200);
    expect(await mutate('alice', 'answer', { ...reply, decision: 'rejected' })).toMatchObject({
      status: 409,
      error: { message: 'This was already approved.', reason: 'workflow-approval-answered' },
    });
    await until(async () => (await getRun('r1'))?.status === 'completed');
    expect((await query('alice', 'approvals')).data).toEqual([]);
  });

  test('a start answers its refusal with the reason a client can read', async () => {
    serve();
    h.runner.gateway.readBundle = async () =>
      ok({
        state: 'ready',
        bundle: JSON.parse(runOf('x', CALLED.replace('inner', 'w')).definition),
        filePath: 'w.yaml',
      });
    const refused = await mutate('alice', 'start', { id: 't1', name: 'w', digest: 'other' });
    expect(refused).toMatchObject({ status: 409, error: { reason: 'workflow-differs' } });
    expect((await query('alice', 'list', { projectId: 'p1' })).data).toEqual([]);
  });

  test('a run that waits for an answer is listed before newer ones', async () => {
    await askedRun();
    const ended = { ...runOf('r2', CALLED), threadId: 't2', createdAt: Date.now() + 1_000 };
    seedThread(t.db, { id: 't2', projectId: 'p1', userId: 'alice' });
    await insertRun(ended, { owner: 'x', expiresAt: Date.now() + 60_000 });
    await mutate('alice', 'cancel', { id: 'r2' });
    const runs = (await query('alice', 'list', { projectId: 'p1' })).data as WorkflowRunSummary[];
    expect(runs.map(({ id, status }) => `${id} ${status}`)).toEqual(['r1 running', 'r2 cancelled']);
  });
});

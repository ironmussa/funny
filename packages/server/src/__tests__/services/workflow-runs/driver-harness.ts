import type {
  WorkflowStepAnswer,
  WorkflowStepAction,
} from '@funny/shared/contracts/workflow-steps';
import type { JsonObject } from '@funny/shared/json';
import { parseWorkflowYaml, workflowDigest, type WorkflowBundle } from '@funny/workflows';
import { eq } from 'drizzle-orm';
import { err, ok, type Result } from 'neverthrow';

import { db } from '../../../db/index.js';
import { messages, threads, workflowRunExecutions } from '../../../db/schema.js';
import { createThreadWaits } from '../../../services/thread-waits/thread-waits.js';
import { createLeaseGate } from '../../../services/workflow-engine/lease-gate.js';
import {
  createRunDriver,
  type RunDriver,
  type RunDriverDeps,
} from '../../../services/workflow-runs/run-driver.js';
import { getRun } from '../../../services/workflow-runs/run-store.js';
import type {
  RunnerGateway,
  RunnerRefusal,
} from '../../../services/workflow-runs/runner-gateway.js';
import { seedThread } from '../../helpers/test-db.js';
import { installRunDb, newRun } from './run-fixtures.js';

const away: RunnerRefusal = { kind: 'away', message: 'runner unavailable' };

type Step = { action: WorkflowStepAction; answer: WorkflowStepAnswer };

/** A runner that creates threads in the database and holds steps in memory, as the real one does. */
function fakeRunner(testDb: Parameters<typeof seedThread>[0]) {
  const steps = new Map<string, Step>();
  const state = {
    online: true,
    bundle: undefined as WorkflowBundle | undefined,
    /** Every creation asked for, also those of a thread that exists. */
    created: [] as JsonObject[],
    sent: [] as Array<{ threadId: string; content: string }>,
    stopped: [] as string[],
    steps,
    startedActions: [] as WorkflowStepAction[],
    /** Runs when a thread was created or got a message: what its agent does. */
    agent: (_threadId: string, _prompt: string): void | Promise<void> => {},
    /** What a step answers at once; undefined keeps it running. */
    onStep: (_action: WorkflowStepAction): WorkflowStepAnswer | undefined => ({
      state: 'done',
      result: { ok: true, output: 'done' },
    }),
    /** Forget every step, as a restart does. */
    restart: () => steps.clear(),
  };
  const reach = async <T>(work: () => T | Promise<T>): Promise<Result<T, RunnerRefusal>> =>
    state.online ? ok(await work()) : err(away);

  const gateway: RunnerGateway = {
    readBundle: async () =>
      state.bundle
        ? ok({ state: 'ready', bundle: state.bundle, filePath: '.funny/workflows/w.yaml' })
        : ok({ state: 'preparing' }),
    createThread: (_userId, body) =>
      reach(async () => {
        state.created.push(body as JsonObject);
        const id = String(body.id);
        seedThread(testDb, { id, projectId: 'p1', userId: 'alice', status: 'running' });
        await state.agent(id, String(body.prompt));
      }),
    followUp: (_userId, threadId, content) =>
      reach(async () => {
        state.sent.push({ threadId, content });
        await say(threadId, 'user', content);
        await db.update(threads).set({ status: 'running' }).where(eq(threads.id, threadId));
        await state.agent(threadId, content);
      }),
    stopThread: (_userId, threadId) =>
      reach(async () => {
        state.stopped.push(threadId);
        await finish(threadId, 'stopped');
      }),
    startStep: (_userId, _threadId, key, action) =>
      reach(() => {
        const known = steps.get(key);
        if (known) return known.answer;
        state.startedActions.push(action);
        const answer = state.onStep(action) ?? { state: 'running' as const };
        steps.set(key, { action, answer });
        return answer;
      }),
    readStep: (_userId, _threadId, key) => reach(() => steps.get(key)?.answer ?? null),
    stopStep: (_userId, _threadId, key) =>
      reach(() => {
        state.stopped.push(key);
      }),
  };
  return Object.assign(state, { gateway });
}

let clock = 0;
/** A time no other message or finish of the test has. */
const tick = () => new Date((clock = Math.max(clock + 1, Date.now()))).toISOString();

async function say(threadId: string, role: 'user' | 'assistant', content: string) {
  await db
    .insert(messages)
    .values({ id: crypto.randomUUID(), threadId, role, content, timestamp: tick() });
}

async function finish(threadId: string, status: string) {
  await db.update(threads).set({ status, completedAt: tick() }).where(eq(threads.id, threadId));
}

/** The agent of `threadId` answers and its turn ends. */
export async function answer(threadId: string, text: string): Promise<void> {
  await say(threadId, 'assistant', text);
  await finish(threadId, 'completed');
}

/** The bundle of `files` (YAML by name), whose first one runs. */
export function bundleOf(files: Record<string, string>): {
  bundle: WorkflowBundle;
  digest: string;
} {
  const name = Object.keys(files)[0]!;
  const parsed = new Map(
    Object.entries(files).map(([file, yaml]) => {
      const result = parseWorkflowYaml(yaml);
      if (!result.ok) throw new Error(JSON.stringify(result.error));
      return [file, { workflow: result.workflow, yaml }];
    }),
  );
  return { bundle: { name, workflows: files, agents: {} }, digest: workflowDigest(parsed, name) };
}

export const runHarness = async () => runHarnessOver(await installRunDb());

/** Servers and a runner over a database that is already the process's. */
export function runHarnessOver(testDb: Parameters<typeof seedThread>[0]) {
  const lifecycle = { setStatus: async () => err(notUsed), setStage: async () => err(notUsed) };
  const runner = fakeRunner(testDb);
  const events: Array<{ type: string; threadId?: string; data?: unknown }> = [];
  const servers: RunDriver[] = [];
  /** A server process: its driver, with its own name in the leases. */
  const server = (owner: string, patch: Partial<RunDriverDeps> = {}) => {
    const driver = createRunDriver({
      owner,
      runner: runner.gateway,
      lifecycle,
      waitThread: createThreadWaits({ pollMs: 3, resumeGraceMs: 0 }),
      gate: createLeaseGate({ pollMs: 3 }),
      toBrowser: (_userId, event) => void events.push(event),
      mayStartWork: async () => true,
      retryMs: 3,
      ...patch,
    });
    servers.push(driver);
    return driver;
  };
  /** Stop every server: one left working would write to the next test's database. */
  const close = () => Promise.all(servers.map((driver) => driver.stop()));
  return { testDb, lifecycle, runner, events, server, close };
}

const notUsed = { status: 500, message: 'not used' };

export function runOf(id: string, yaml: string, called: Record<string, string> = {}) {
  const { bundle, digest } = bundleOf({ w: yaml, ...called });
  return newRun(id, {
    definition: JSON.stringify(bundle),
    digest,
    inputs: JSON.stringify({ prompt: 'do it', threadId: 't1' }),
    createdAt: Date.now(),
  });
}

/** Wait until `check` holds. */
export async function until(check: () => boolean | Promise<boolean>, what = 'it'): Promise<void> {
  const end = Date.now() + 5_000;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(2);
  }
}

export const ended = (id: string) =>
  until(async () => (await getRun(id))?.status !== 'running', `the end of ${id}`);

export const executionsOf = (id: string) =>
  db.select().from(workflowRunExecutions).where(eq(workflowRunExecutions.runId, id));

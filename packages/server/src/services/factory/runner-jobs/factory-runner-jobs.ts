/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: infrastructure-adapter
 * @domain layer: infrastructure
 *
 * Start, poll and stop a job on the runner of a run's thread (a regression
 * proof, a factory step), as the thread's owner: every request goes through the
 * certified runner sink (`withRunnerFor`), never to another user's runner.
 */

import { parseStoredJson } from '@funny/shared/json-validation';
import type {
  laneConflictsSchema,
  startFactoryStepSchema,
  startRegressionProofSchema,
} from '@ironmussa/funny-runtime/validation/schemas';
import { err, ok, type Result } from 'neverthrow';
import { z } from 'zod';

import { log } from '../../../lib/logger.js';
import { authorizedRunnerRequests, runnerActor, withRunnerFor } from '../../runner-access/index.js';
import type { RunnerPorts } from '../../runner-thread-launcher.js';
import { noteSandboxUse, wakeSandboxForWork } from '../../thread-sandboxes/sandbox-use.js';

/** The prefix of an error that means the runner could not be reached (the wait may ride it out). */
export const RUNNER_UNAVAILABLE_PREFIX = 'runner unavailable: ';
const SANDBOX_ASLEEP = `${RUNNER_UNAVAILABLE_PREFIX}thread-sandbox-unavailable`;

/** The runner's `POST /api/threads/:id/regression-proof` body (its `startRegressionProofSchema`). */
export type RegressionProofJobBody = z.input<typeof startRegressionProofSchema>;

/** The runner's `POST /api/threads/:id/factory-steps` body (its `startFactoryStepSchema`). */
export type FactoryStepJobBody = z.input<typeof startFactoryStepSchema>;

/** The runner's `POST /api/projects/:id/lane-conflicts` body (its `laneConflictsSchema`). */
export type LaneConflictsBody = z.input<typeof laneConflictsSchema>;

/** What a factory request to a runner carries: a proof, a step, or the cross-lane check. */
export type RunnerJobBody = RegressionProofJobBody | FactoryStepJobBody | LaneConflictsBody;

const runnerErrorBody = z.object({ error: z.string() }).passthrough();

/** The runner's `{ error }` message, when its answer carries one. */
function runnerErrorText(body: string | null | undefined): string | null {
  if (!body) return null;
  const parsed = parseStoredJson(runnerErrorBody, body, 'runner error');
  return parsed.ok ? parsed.value.error.slice(0, 500) : null;
}

/** One request to the thread's runner: its status and body, or why it could not be sent. */
async function send(
  ports: RunnerPorts,
  userId: string,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body: RunnerJobBody | null,
): Promise<Result<{ status: number; body: string | null }, string>> {
  const sink = authorizedRunnerRequests(ports.requests);
  try {
    const sent = await withRunnerFor(
      runnerActor({ userId }),
      { kind: 'request', path, query: {} },
      ports.presence,
      (actor, runner, proof) =>
        sink.send(actor, runner, proof, {
          method,
          path,
          headers: body ? { 'Content-Type': 'application/json' } : {},
          body: body ? JSON.stringify(body) : null,
        }),
    );
    if (sent.isErr()) return err(`${RUNNER_UNAVAILABLE_PREFIX}${sent.error.reason}`);
    return ok({ status: sent.value.status, body: sent.value.body ?? null });
  } catch (error) {
    return err(error instanceof Error ? error.message : String(error));
  }
}

/** The thread a job route is about, when it is about one. */
const threadOfPath = (path: string): string | null =>
  /^\/api\/threads\/([^/]+)\//.exec(path)?.[1] ?? null;

/**
 * `send` for work on a thread's machine: a sandbox that sleeps is woken first
 * (waiting for a free machine if it must), and one that works counts as used.
 */
async function sendWork(
  ports: RunnerPorts,
  userId: string,
  method: 'GET' | 'POST',
  path: string,
  body: RunnerJobBody | null,
): Promise<Result<{ status: number; body: string | null }, string>> {
  const threadId = threadOfPath(path);
  if (threadId) await noteSandboxUse(threadId);
  const sent = await send(ports, userId, method, path, body);
  const asleep = sent.isErr() && sent.error === SANDBOX_ASLEEP;
  if (!threadId || method !== 'POST' || !asleep) return sent;
  return (await wakeSandboxForWork(threadId, userId))
    ? send(ports, userId, method, path, body)
    : sent;
}

/** The runner's answer parsed with `schema`, or why not (its status and message). */
function answer<T>(
  sent: { status: number; body: string | null },
  schema: z.ZodType<T>,
  label: string,
): Result<T, string> {
  if (sent.status >= 400) {
    const reason = runnerErrorText(sent.body);
    return err(`runner answered ${sent.status}${reason ? `: ${reason}` : ''}`);
  }
  const parsed = parseStoredJson(schema, sent.body ?? '{}', label);
  return parsed.ok ? ok(parsed.value) : err(`invalid ${label}`);
}

/** Start a job at `path` (POST); the runner's answer as `schema` says. */
export async function startRunnerJob<T>(
  ports: RunnerPorts,
  userId: string,
  path: string,
  body: RunnerJobBody,
  schema: z.ZodType<T>,
  label: string,
): Promise<Result<T, string>> {
  const sent = await sendWork(ports, userId, 'POST', path, body);
  return sent.andThen((value) => answer(value, schema, label));
}

const POLL_ANSWER = z.object({ state: z.string(), result: z.unknown().optional() });

/** Poll a job at `path` (GET). A 404 is `notFound`: the runner restarted and lost it. */
export async function pollRunnerJob(
  ports: RunnerPorts,
  userId: string,
  path: string,
  notFound: string,
  label: string,
): Promise<Result<{ state: string; result?: unknown }, string>> {
  const sent = await sendWork(ports, userId, 'GET', path, null);
  return sent.andThen((value) =>
    value.status === 404 ? err(notFound) : answer(value, POLL_ANSWER, label),
  );
}

/** Stop a job at `path` (DELETE), best effort: a failure is logged. */
export async function cancelRunnerJob(
  ports: RunnerPorts,
  userId: string,
  path: string,
  what: string,
): Promise<void> {
  const sent = await send(ports, userId, 'DELETE', path, null);
  if (sent.isOk() && (sent.value.status < 400 || sent.value.status === 404)) return;
  const error = sent.isErr() ? sent.error : `runner answered ${sent.value.status}`;
  log.warn(`Issue factory could not stop ${what}`, { namespace: 'factory', path, error });
}

const SETUP_STATUS_ANSWER = z.object({
  phase: z.enum(['creating', 'queued', 'running', 'done', 'failed', 'unknown']),
  queue: z.string().optional(),
  position: z.number().int().positive().optional(),
});

/** Where a thread's worktree preparation stands on its runner (`GET /api/threads/:id/setup-status`). */
export type RunnerSetupStatus = z.infer<typeof SETUP_STATUS_ANSWER>;

/**
 * Read where the thread's worktree preparation stands on the enabler's runner
 * (openspec worktree-setup-queue, D6), through the certified sink.
 */
export async function readSetupStatusOnRunner(
  ports: RunnerPorts,
  userId: string,
  threadId: string,
): Promise<Result<RunnerSetupStatus, string>> {
  const path = `/api/threads/${encodeURIComponent(threadId)}/setup-status`;
  const sent = await send(ports, userId, 'GET', path, null);
  return sent.andThen((value) => answer(value, SETUP_STATUS_ANSWER, 'setup status'));
}

const LANE_CONFLICTS_ANSWER = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('unavailable'), reason: z.string() }),
  z.object({
    kind: z.literal('checked'),
    conflicts: z.array(z.object({ a: z.string(), b: z.string(), paths: z.array(z.string()) })),
    missing: z.array(z.string()),
    fetched: z.boolean(),
  }),
]);

/** What the runner's cross-lane conflict check found (`checkBranchConflicts` in core). */
export type LaneConflictsAnswer = z.infer<typeof LANE_CONFLICTS_ANSWER>;

/**
 * Ask the project's runner, as `userId`, whether each pair of `branches`
 * merges without a conflict (openspec factory-lanes D7). Read-only there.
 */
export async function checkLaneConflictsOnRunner(
  ports: RunnerPorts,
  userId: string,
  projectId: string,
  branches: string[],
): Promise<Result<LaneConflictsAnswer, string>> {
  const path = `/api/projects/${encodeURIComponent(projectId)}/lane-conflicts`;
  const sent = await send(ports, userId, 'POST', path, { branches });
  return sent.andThen((value) => answer(value, LANE_CONFLICTS_ANSWER, 'lane conflict check'));
}

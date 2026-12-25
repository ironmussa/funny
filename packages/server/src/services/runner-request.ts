/**
 * @domain subdomain: Runner Orchestration
 * @domain type: infrastructure-adapter
 * @domain layer: infrastructure
 *
 * One HTTP request of the server to a user's runner, for work the server
 * starts itself (the factory's jobs, an automation's check), and the reading
 * of its answer.
 */

import { parseStoredJson } from '@funny/shared/json-validation';
import { err, ok, type Result } from 'neverthrow';
import { z } from 'zod';

import { authorizedRunnerRequests, runnerActor, withRunnerFor } from './runner-access/index.js';
import type { RunnerPorts } from './runner-thread-launcher.js';

/** The prefix of an error that means the runner could not be reached (the wait may ride it out). */
export const RUNNER_UNAVAILABLE_PREFIX = 'runner unavailable: ';

export interface RunnerReply {
  status: number;
  body: string | null;
}

const runnerErrorBody = z.object({ error: z.string() }).passthrough();

/** The runner's `{ error }` message, when its answer carries one. */
export function runnerErrorText(body: string | null | undefined): string | null {
  if (!body) return null;
  const parsed = parseStoredJson(runnerErrorBody, body, 'runner error');
  return parsed.ok ? parsed.value.error.slice(0, 500) : null;
}

/**
 * One request to the runner that serves `path` for `userId`, through the certified
 * sink: its status and body, or why it could not be sent. Never another user's runner.
 */
export async function requestRunner<Body>(
  ports: RunnerPorts,
  userId: string,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body: Body | null,
): Promise<Result<RunnerReply, string>> {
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

/** The runner's answer parsed with `schema`, or why not (its status and message). */
export function runnerAnswer<T>(
  sent: RunnerReply,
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

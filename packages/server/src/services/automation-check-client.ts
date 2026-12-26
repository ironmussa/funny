/**
 * An automation's check on its owner's runner: start it, read where it stands,
 * stop it. A run's check works in the workspace of the run's thread (openspec
 * automation-workspace, D3); a trial names the project, and its runner makes a
 * temporary checkout. The runner is the thread's or the project's, never
 * another user's.
 *
 * @domain subdomain: Automation
 * @domain type: infrastructure-adapter
 * @domain layer: infrastructure
 */

import {
  checkJobAnswer,
  type CheckJobAnswer,
  checkStarted,
} from '@funny/shared/contracts/automation-checks';
import type { AutomationCheck } from '@funny/shared/contracts/automations';
import { err, type Result } from 'neverthrow';

import {
  requestRunner,
  RUNNER_UNAVAILABLE_PREFIX,
  runnerAnswer,
  runnerErrorText,
} from './runner-request.js';
import type { RunnerPorts } from './runner-thread-launcher.js';
import { requestThreadRunner } from './thread-sandboxes/sandbox-use.js';

export type CheckTarget = { userId: string } & ({ threadId: string } | { projectId: string });

/** `unreachable`: the runner did not answer now and may later; the check may go on there. */
export interface CheckCallError {
  unreachable: boolean;
  message: string;
}

const pathOf = (target: CheckTarget, jobId?: string) => {
  const about =
    'threadId' in target
      ? `threads/${encodeURIComponent(target.threadId)}`
      : `projects/${encodeURIComponent(target.projectId)}`;
  return `/api/${about}/automation-checks${jobId ? `/${encodeURIComponent(jobId)}` : ''}`;
};

const callError = (message: string): CheckCallError =>
  message.startsWith(RUNNER_UNAVAILABLE_PREFIX)
    ? { unreachable: true, message: 'the runner is not connected' }
    : { unreachable: false, message };

/** A thread's check runs on its machine, a sandbox included: woken for it, and kept awake. */
const sendToTarget = (
  ports: RunnerPorts,
  target: CheckTarget,
  method: 'GET' | 'POST',
  path: string,
  body: AutomationCheck | null,
) =>
  'threadId' in target
    ? requestThreadRunner(ports, target, method, path, body)
    : requestRunner(ports, target.userId, method, path, body);

/** Start a check; its job's id on the runner. */
export async function startCheck(
  ports: RunnerPorts,
  target: CheckTarget,
  check: AutomationCheck,
): Promise<Result<string, CheckCallError>> {
  const sent = await sendToTarget(ports, target, 'POST', pathOf(target), check);
  return sent
    .andThen((reply) =>
      // A route the runner does not have answers 404 without a reason.
      reply.status === 404 && !runnerErrorText(reply.body)
        ? err('this runner cannot run checks yet: update the runner')
        : runnerAnswer(reply, checkStarted, 'check'),
    )
    .map((started) => started.jobId)
    .mapErr(callError);
}

/** Where a check stands on the runner. */
export async function readCheck(
  ports: RunnerPorts,
  target: CheckTarget,
  jobId: string,
): Promise<Result<CheckJobAnswer, CheckCallError>> {
  const path = pathOf(target, jobId);
  const sent = await sendToTarget(ports, target, 'GET', path, null);
  return sent
    .andThen((reply) =>
      reply.status === 404
        ? err('the runner restarted while the check ran')
        : runnerAnswer(reply, checkJobAnswer, 'check result'),
    )
    .mapErr(callError);
}

/** Stop a check, best effort: the runner also stops it at its own limit. */
export async function cancelCheck(
  ports: RunnerPorts,
  target: CheckTarget,
  jobId: string,
): Promise<void> {
  await requestRunner(ports, target.userId, 'DELETE', pathOf(target, jobId), null);
}

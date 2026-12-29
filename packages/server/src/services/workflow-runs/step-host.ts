/**
 * @domain subdomain: Workflow Runs
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 *
 * What the steps of a run share while this server drives it (openspec
 * durable-workflow-runs, D5): the run they belong to, its owner's runner, and
 * waiting for that runner when it is away.
 */
import { sleep as interruptibleSleep } from '@funny/shared/async';
import { err, ok, type Result } from 'neverthrow';

import type { WaitThread } from '../thread-waits/thread-waits.js';
import type { RunnerGateway, RunnerRefusal } from './runner-gateway.js';
import type { StepWork } from './step-work.js';

/** How long a step waits for its owner's runner before it fails. */
const RUNNER_WAIT_MS = 24 * 60 * 60_000;
const RUNNER_RETRY_MS = 5_000;
/** Answers in a row that leave it open whether the runner did what it was asked. */
const MAX_UNSURE = 5;

export interface StepRun {
  id: string;
  userId: string;
  projectId: string;
  threadId: string;
  workflowName: string;
}

export interface StepHost {
  run: StepRun;
  runner: RunnerGateway;
  waitThread: WaitThread;
  /** This server lets go of the run: what its steps started goes on for the next one. */
  released(): boolean;
  /** Whether the step named by `key` waits for the runner: the run shows it. */
  waitingForRunner(key: string, waiting: boolean): Promise<void>;
  /** The approval step stored as `nodeId` waits for its owner: the browser shows it. */
  asks(nodeId: string): void;
  /** Resolves when the approval may be answered: at once here, after `ms` elsewhere. */
  answerOf(approvalId: string, ms: number, signal: AbortSignal): Promise<void>;
  now(): number;
  /** How often the runner is asked again (tests shorten it). */
  retryMs?: number;
}

export const STOPPED = 'The run was stopped.';

/** Pause `ms`, or less when the step must stop. */
export const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  interruptibleSleep(ms, signal).catch(() => undefined);

/**
 * Ask the runner until it took the request, for at most a day while it is
 * away. After an answer that is none, `settle` says what came of the request
 * all the same, or undefined to ask again.
 */
export async function onceRunnerTakes<T>(
  host: StepHost,
  work: StepWork,
  request: () => Promise<Result<T, RunnerRefusal>>,
  settle: (kind: 'away' | 'unsure') => Promise<Result<T, string> | undefined>,
): Promise<Result<T, string>> {
  const { signal } = work;
  const absence = runnerAbsence(host, work);
  let unsure = 0;
  while (!signal.aborted) {
    const answer = await request();
    if (answer.isOk()) {
      await absence.over();
      return ok(answer.value);
    }
    const { kind, message } = answer.error;
    if (kind === 'refused') return err(message);
    const settled = await settle(kind);
    if (settled) {
      await absence.over();
      return settled;
    }
    if (kind === 'unsure') {
      unsure += 1;
      if (unsure >= MAX_UNSURE) return err(message);
    } else if (!(await absence.goesOn())) {
      return err('Your runner was not connected for 24 hours.');
    }
    await pause(host.retryMs ?? RUNNER_RETRY_MS, signal);
  }
  return err(STOPPED);
}

/** How long the step has waited for the runner, stored so a restart does not begin again. */
function runnerAbsence(host: StepHost, work: StepWork) {
  const since = work.current().waitingSince ?? host.now();
  const over = async () => {
    await host.waitingForRunner(work.key(), false);
    if (work.current().waitingSince !== undefined) await work.save({ waitingSince: undefined });
  };
  return {
    over,
    /** Wait on, or false after a day. */
    async goesOn(): Promise<boolean> {
      if (host.now() - since >= RUNNER_WAIT_MS) {
        await over();
        return false;
      }
      if (work.current().waitingSince === undefined) await work.save({ waitingSince: since });
      await host.waitingForRunner(work.key(), true);
      return true;
    },
  };
}

/**
 * @domain subdomain: Workflow Runs
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * The workflow runs of ordinary threads (openspec durable-workflow-runs),
 * stored and driven by the server. This file wires the process's one driver:
 * it takes the runs a stopped server left at start and every minute, and
 * deletes the ones that ended long ago.
 */
import { scheduleRepeating } from '@funny/shared/async';
import { errorMessage } from '@funny/shared/errors';

import { log } from '../../lib/logger.js';
import type { BrowserEventSink } from '../runner-ports.js';
import type { RunnerPorts } from '../runner-thread-launcher.js';
import { createThreadWaits } from '../thread-waits/thread-waits.js';
import { mayStartWork } from '../work-access.js';
import { createLeaseGate } from '../workflow-engine/lease-gate.js';
import { createRunControl, type RunControl } from './run-control.js';
import { createRunDriver, type RunDriver } from './run-driver.js';
import type { ThreadLifecycle } from './run-provider.js';
import { deleteRunsEndedBefore, getRun, workingRunOf } from './run-store.js';
import { createRunnerGateway } from './runner-gateway.js';

const SWEEP_MS = 60_000;
/** How long an ended run stays in the list. */
const KEEP_ENDED_MS = 90 * 24 * 60 * 60_000;

interface Service {
  driver: RunDriver;
  control: RunControl;
  stop(): Promise<void>;
}

let service: Service | null = null;

type OnError = NonNullable<NonNullable<Parameters<typeof scheduleRepeating>[2]>['onError']>;

const warn =
  (message: string): OnError =>
  (error) =>
    log.warn(message, { namespace: 'workflow-runs', error: errorMessage(error) });

/** Start driving runs, with the server's runner transport. */
export function startWorkflowRuns(deps: {
  ports: RunnerPorts;
  browserEvents: BrowserEventSink;
  lifecycle: ThreadLifecycle;
}): void {
  const runner = createRunnerGateway(deps.ports);
  const gate = createLeaseGate();
  const driver = createRunDriver({
    owner: crypto.randomUUID(),
    runner,
    lifecycle: deps.lifecycle,
    waitThread: createThreadWaits(),
    gate,
    toBrowser: (userId, event) => deps.browserEvents.toUser(userId, event),
    mayStartWork,
  });
  const tick = async () => {
    await driver.sweep();
    await deleteRunsEndedBefore(Date.now() - KEEP_ENDED_MS);
  };
  void tick().catch(warn('Could not take the workflow runs left by another server'));
  const timer = scheduleRepeating(tick, SWEEP_MS, {
    unref: true,
    onError: warn('Could not sweep the workflow runs'),
  });
  service = {
    driver,
    control: createRunControl({ driver, runner, mayStartWork }),
    async stop() {
      timer.stop();
      await driver.stop();
      gate.stop();
    },
  };
}

/** Let go of every run: the next server takes them, and their agents go on meanwhile. */
export async function stopWorkflowRuns(): Promise<void> {
  const stopped = service;
  service = null;
  await stopped?.stop();
}

/** Cancel the working run of a thread that is archived or deleted, and wait until its steps stop. */
export async function cancelRunOfThread(threadId: string): Promise<void> {
  if (!service) return;
  const { driver } = service;
  const working = await workingRunOf(threadId);
  const run = working && (await getRun(working.id));
  if (run && (await driver.cancel(run))) await driver.settled(run.id);
}

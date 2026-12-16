/**
 * `funny_run_checks` waits for a place in its project's `checks` queue (openspec
 * worktree-setup-queue, D4): tests, typechecks, lint and builds of several
 * agents of one project do not all run at once on the runner.
 */
import {
  CHECKS_QUEUE,
  commandQueues,
  queueLimit,
  readProjectConfig,
  resolveSetupSettings,
  type CommandQueues,
  type QueueRelease,
} from '@funny/core/ports';

import { recordHistogram } from '../../lib/telemetry.js';

export interface ChecksPlace {
  release: QueueRelease;
  /** 1-based place it waited at; 0 when it got its place at once. */
  waitedAt: number;
  waitedMs: number;
}

/** Wait for a place in `projectPath`'s `checks` queue; rejects when `signal` aborts first. */
export async function acquireChecksPlace(
  projectPath: string,
  options: {
    signal?: AbortSignal;
    onPosition?: (position: number) => void;
    queues?: CommandQueues;
  } = {},
): Promise<ChecksPlace> {
  const limit = queueLimit(resolveSetupSettings(readProjectConfig(projectPath)), CHECKS_QUEUE);
  const started = Date.now();
  let waitedAt = 0;
  const release = await (options.queues ?? commandQueues).acquire({
    project: projectPath,
    queue: CHECKS_QUEUE,
    limit,
    signal: options.signal,
    onPosition: (position) => {
      waitedAt ||= position;
      options.onPosition?.(position);
    },
  });
  const waitedMs = Date.now() - started;
  recordHistogram('command.queue.wait.duration', waitedMs, {
    unit: 'ms',
    attributes: { queue: CHECKS_QUEUE, source: 'checks', position: waitedAt, limit },
  });
  return { release, waitedAt, waitedMs };
}

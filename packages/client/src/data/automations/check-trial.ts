import { sleep } from '@funny/shared/async';
import { CHECK_PREPARATION_MINUTES } from '@funny/shared/contracts/automation-checks';
import type { AutomationCheck, CheckTrial } from '@funny/shared/contracts/automations';

import { automationsApi } from '@/lib/api/automations';

/** How a tried check ended. */
export type EndedTrial = Exclude<CheckTrial, { state: 'running' }>;

const POLL_MS = 2_000;

/** How long a trial may take: preparing its checkout, then the command's own limit. */
const trialLimitMs = (check: AutomationCheck) =>
  (CHECK_PREPARATION_MINUTES + check.timeout_minutes) * 60_000;

/**
 * Runs a check once on the caller's runner and waits for what it found. Nothing
 * is stored and no agent starts. Answers null once `signal` is aborted: the
 * runner ends the command by its own limit.
 */
export async function tryCheck(
  projectId: string,
  check: AutomationCheck,
  signal: AbortSignal,
  pollMs = POLL_MS,
): Promise<EndedTrial | null> {
  const started = await automationsApi.tryCheck({ projectId, check });
  if (signal.aborted) return null;
  if (started.isErr()) return { state: 'failed', reason: started.error.message };

  const { jobId } = started.value;
  const deadline = Date.now() + trialLimitMs(check);
  while (Date.now() < deadline) {
    await sleep(pollMs, signal).catch(() => undefined);
    if (signal.aborted) return null;
    const read = await automationsApi.checkTrial({ projectId, jobId });
    if (signal.aborted) return null;
    // A read that fails (the network, a server restarting) is asked again.
    if (read.isOk() && read.value.state !== 'running') return read.value;
  }
  return { state: 'failed', reason: 'The check did not answer in time' };
}

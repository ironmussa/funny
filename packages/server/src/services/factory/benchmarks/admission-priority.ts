/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Slot allocation between live factory runs and benchmark trials:
 * trials count toward `maxConcurrent`, and queued live issues always take
 * priority over queued benchmark trials.
 */

export interface SlotAllocationInput<TIssue, TTrial> {
  maxConcurrent: number;
  activeRuns: number;
  activeTrials: number;
  queuedIssues: readonly TIssue[];
  queuedTrials: readonly TTrial[];
}

export interface SlotAllocationResult<TIssue, TTrial> {
  admitIssues: TIssue[];
  admitTrials: TTrial[];
}

export function allocateFactorySlots<TIssue, TTrial>(
  input: SlotAllocationInput<TIssue, TTrial>,
): SlotAllocationResult<TIssue, TTrial> {
  const available = Math.max(0, input.maxConcurrent - input.activeRuns - input.activeTrials);
  if (available === 0) return { admitIssues: [], admitTrials: [] };

  const admitIssues = input.queuedIssues.slice(0, available);
  const remaining = available - admitIssues.length;
  const admitTrials = remaining > 0 ? input.queuedTrials.slice(0, remaining) : [];
  return { admitIssues, admitTrials };
}

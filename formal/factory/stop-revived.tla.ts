// A parked run (waiting_human). Writer 1: the PR comment sweep / take-over
// reads the run (listOpen / reopenableByThread: parked), then later calls
// runs.reopen(), a CAS from RETRYABLE_STATES = failed|waiting_human|no_change|stopped.
// Writer 2: a member's Stop, a CAS from LIVE_STATES to stopped.
//
// Fixed in #666 (commit 5aa0189).
// Expected: FAILS stopIsFinal (documents the pre-fix race).

let state: 'waiting_human' | 'stopped' | 'queued' = 'waiting_human';
let sweepSaw = false;
let sweepDone = false;
let memberStopped = false;

const RETRYABLE = (s: string) => s === 'waiting_human' || s === 'stopped';

export const sweepRead = () => {
  if (!sweepSaw && !sweepDone && state === 'waiting_human') sweepSaw = true;
};
export const sweepReopen = () => {
  if (sweepSaw) {
    if (RETRYABLE(state)) state = 'queued';
    sweepSaw = false;
    sweepDone = true;
  }
};
export const memberStop = () => {
  if (!memberStopped && (state === 'waiting_human' || state === 'queued')) {
    state = 'stopped';
    memberStopped = true;
  }
};
// A stop is final unless the member retries; nothing else may put it back in flight.
export const stopIsFinal = () => !(memberStopped && state === 'queued');

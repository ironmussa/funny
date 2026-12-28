// factory-runs-parked.ts reopen() after the fix of #666. A parked run (waiting_human) read
// by a writer that is not a member's Retry (the comment sweep, a take-over, an approval, CI
// coming back), which later calls reopen(). Its compare-and-set now starts from
// REOPEN_STATES, which leaves `stopped` out; only a member's Retry uses RETRYABLE_STATES.
// Both ways back, into a free slot (`queued`) and into the line (`requested`), use the
// same from-states.
//
// Companion of stop-revived.tla.ts, the protocol before the fix.
// Expected: PASSES stopIsFinal. Reopening from RETRYABLE_STATES violates it.

let state: 'waiting_human' | 'stopped' | 'queued' | 'requested' = 'waiting_human';
let sweepSaw = false;
let takeOverSaw = false;
let stopHolds = false; // a member stopped the run and has not retried it since
let stops = 0;

const reopenable = (s: string) => s === 'waiting_human'; // REOPEN_STATES
const retryable = (s: string) => s === 'waiting_human' || s === 'stopped'; // RETRYABLE_STATES

export const sweepRead = () => {
  if (!sweepSaw && state === 'waiting_human') sweepSaw = true;
};
export const sweepReopen = () => {
  if (sweepSaw) {
    if (reopenable(state)) state = 'queued';
    sweepSaw = false;
  }
};
export const takeOverRead = () => {
  if (!takeOverSaw && state === 'waiting_human') takeOverSaw = true;
};
// The factory is full: the run goes to the head of the line instead.
export const takeOverReopenQueued = () => {
  if (takeOverSaw) {
    if (reopenable(state)) state = 'requested';
    takeOverSaw = false;
  }
};
export const memberStop = () => {
  if (stops < 2 && state !== 'stopped') {
    state = 'stopped';
    stopHolds = true;
    stops += 1;
  }
};
export const memberRetry = () => {
  if (retryable(state)) {
    state = 'queued';
    stopHolds = false;
  }
};
export const park = () => {
  if (state === 'queued') state = 'waiting_human';
};

// A stop is final unless the member retries; nothing else may put it back in flight.
export const stopIsFinal = () => !(stopHolds && state !== 'stopped');

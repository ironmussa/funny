// factory-merge-queue.ts after the fix of #666. A batch of two members, A then B, tested
// on the queue branch. The leader's `left` (factory-queue-port.ts) now reads the member's
// STORED run: stillAsTested asks it for every member after CI, and land asks it again right
// before each merge, since a member may be stopped while the earlier ones merge.
//
// The merge itself is a GitHub call, so a stop that lands after the last `left` read and
// before GitHub answers cannot be honoured: the pull request merges and the run stays
// `stopped`. No order of reads closes that window; the invariant is about every stop
// recorded before the member's last check.
//
// Companion of batch-stopped.tla.ts, the protocol before the fix.
// Expected: PASSES stoppedNeverMerges. Dropping the read in `land` violates it.

type Run = 'merging' | 'stopped' | 'merged';
let runA: Run = 'merging';
let runB: Run = 'merging';
let leaderPc: 'testing' | 'askA' | 'mergeA' | 'askB' | 'mergeB' | 'done' = 'testing';
let mergedA = false; // merged on GitHub
let mergedB = false;
let stoppedInTimeA = false; // stopped before the leader's last look at it
let stoppedInTimeB = false;

export const leaderStillAsTested = () => {
  if (leaderPc === 'testing') {
    // A member that left sends the batch back to be rebuilt: nothing merges in this round.
    leaderPc = runA === 'merging' && runB === 'merging' ? 'askA' : 'done';
  }
};
export const leaderAsksA = () => {
  if (leaderPc === 'askA') leaderPc = runA === 'merging' ? 'mergeA' : 'done';
};
export const leaderMergesA = () => {
  if (leaderPc === 'mergeA') {
    mergedA = true;
    if (runA === 'merging') runA = 'merged';
    leaderPc = 'askB';
  }
};
export const leaderAsksB = () => {
  if (leaderPc === 'askB') leaderPc = runB === 'merging' ? 'mergeB' : 'done';
};
export const leaderMergesB = () => {
  if (leaderPc === 'mergeB') {
    mergedB = true;
    if (runB === 'merging') runB = 'merged';
    leaderPc = 'done';
  }
};

export const stopA = () => {
  if (runA === 'merging') {
    runA = 'stopped';
    stoppedInTimeA = leaderPc === 'testing' || leaderPc === 'askA';
  }
};
export const stopB = () => {
  if (runB === 'merging') {
    runB = 'stopped';
    stoppedInTimeB = leaderPc !== 'mergeB' && leaderPc !== 'done';
  }
};

export const stoppedNeverMerges = () =>
  !(stoppedInTimeA && mergedA) && !(stoppedInTimeB && mergedB);

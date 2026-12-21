// A batch leader gathered member M (its run 'merging', PR open, head H).
// Leader: eligible() (gate check, reads reviews/risk/proof, not the state) ->
// CI on the queue branch -> stillAsTested() (PR open, head H, in-memory 'left') -> land (merge PR).
// Member: a person stops M during CI: run -> stopped, its waiter row removed.
//
// Fixed in #666 (commit 3c51c90).
// Expected: FAILS stoppedNeverMerges (documents the pre-fix race).

let runState: 'merging' | 'stopped' | 'merged' = 'merging';
let waiterRow = true;
let leaderPc: 'eligible' | 'testing' | 'checked' | 'landed' = 'eligible';
let leftInMemory = false; // the leader's `states` map: changes only on a failed settle
let prMerged = false;

export const leaderEligible = () => {
  if (leaderPc === 'eligible' && runState === 'merging') leaderPc = 'testing';
};
export const leaderStillAsTested = () => {
  if (leaderPc === 'testing' && !leftInMemory) leaderPc = 'checked';
};
export const leaderLand = () => {
  if (leaderPc === 'checked') {
    prMerged = true; // GitHub merge pinned to H: H unchanged, so it merges
    if (runState === 'merging') runState = 'merged'; // recordMerged: CAS refused from stopped
    leaderPc = 'landed';
  }
};
export const memberStop = () => {
  if (runState === 'merging') {
    runState = 'stopped';
    waiterRow = false;
  }
};
export const stoppedNeverMerges = () => !(prMerged && runState === 'stopped');

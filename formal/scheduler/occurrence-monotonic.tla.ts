// Alternative fix for automation-scheduler.ts (not implemented in #666):
// recordNextRun never moves next_run_at backwards (monotonic write).
// Kept as a reference comparison against occurrence-claims.tla.ts.
//
// Expected: PASSES oneRunPerOccurrence.

let time = 0; // 0: before occurrence 1, 1: occurrence 1 reached
let stored = 1; // automations.next_run_at
let runs = 0; // runs started for occurrence 1

let p1 = 0; // 0 idle, 1 has read the row, 2 done
let p1Stored = 0;

let p2Sched = 0; // 0 not scheduled, 1 nextRun() computed, 2 row written
let p2Planned = 0;
let p2 = 0;
let p2Stored = 0;

export const clockReachesOccurrence = () => {
  if (time === 0) time = 1;
};

export const p2ComputeNextRun = () => {
  if (p2Sched === 0) {
    p2Planned = time === 0 ? 1 : 2;
    p2Sched = 1;
  }
};
export const p2WriteNextRun = () => {
  if (p2Sched === 1) {
    if (stored < p2Planned) stored = p2Planned;
    p2Sched = 2;
  }
};

export const p1ReadRow = () => {
  if (time === 1 && p1 === 0) {
    p1Stored = stored;
    p1 = 1;
  }
};
export const p1Take = () => {
  if (p1 === 1) {
    const next = 2;
    if (!(p1Stored >= next) && stored === p1Stored) {
      stored = next;
      runs += 1;
    }
    p1 = 2;
  }
};

export const p2ReadRow = () => {
  if (time === 1 && p2Sched >= 1 && p2Planned === 1 && p2 === 0) {
    p2Stored = stored;
    p2 = 1;
  }
};
export const p2Take = () => {
  if (p2 === 1) {
    const next = 2;
    if (!(p2Stored >= next) && stored === p2Stored) {
      stored = next;
      runs += 1;
    }
    p2 = 2;
  }
};

export const oneRunPerOccurrence = () => runs <= 1;

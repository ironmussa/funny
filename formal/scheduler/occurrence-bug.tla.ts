// Model of packages/server/src/services/automation-scheduler.ts BEFORE #666.
// Two server processes, one automation, occurrences numbered 1, 2, 3.
// `stored` is automations.next_run_at.
// P1 has been running; its next occurrence is 1 (stored = 1).
// P2 schedules the automation (startup or rescheduleAutomation after an edit)
// shortly before occurrence 1: schedule() -> recordNextRun() computes
// job.nextRun() and then writes it with a plain UPDATE (no compare-and-set).
//
// Expected: FAILS oneRunPerOccurrence (demonstrates the race fixed in #666).

let time = 0; // 0: before occurrence 1, 1: occurrence 1 reached
let stored = 1; // automations.next_run_at
let runs = 0; // runs started for occurrence 1

// P1: fire(id) for occurrence 1 -> takeOccurrence(id, stored)
let p1 = 0; // 0 idle, 1 has read the row, 2 done
let p1Stored = 0;

// P2: schedule() then its own tick for occurrence 1
let p2Sched = 0; // 0 not scheduled, 1 nextRun() computed, 2 row written
let p2Planned = 0;
let p2 = 0;
let p2Stored = 0;

export const clockReachesOccurrence = () => {
  if (time === 0) time = 1;
};

// --- P2 schedule(): recordNextRun is `next = job.nextRun(); await update(next)`
export const p2ComputeNextRun = () => {
  if (p2Sched === 0) {
    p2Planned = time === 0 ? 1 : 2;
    p2Sched = 1;
  }
};
export const p2WriteNextRun = () => {
  if (p2Sched === 1) {
    stored = p2Planned;
    p2Sched = 2;
  }
};

// --- fire(): re-read the row, then occurrenceTaken || claimOccurrence (CAS)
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

// P2's croner job exists once schedule() created it (jobs.set before the write)
// and ticks for occurrence 1 only if it was scheduled before that occurrence.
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

// One run per occurrence across server processes.
export const oneRunPerOccurrence = () => runs <= 1;

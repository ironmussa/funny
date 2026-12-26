// Model of packages/server/src/services/automation-scheduler.ts WITH #680's fix
// (`fire` compares the job's pattern with the stored schedule, and
// `replaceStaleJob` swaps the job without writing `next_run_at`).
// Two server processes, one automation. The member edited the schedule on B
// (rescheduleAutomation runs on B only): B's croner job has the NEW pattern
// (every 2) and its recordNextRun wrote stored = 2 at t = 0. A still holds its
// job with the OLD pattern, created at A's startup: every 6 (each of its times
// is one of the new pattern too) or every 3 (time 3 is not).
// Each tick is one step here: two processes interleaving inside the take of one
// occurrence are occurrence-claims.tla.ts.
//
// Expected: PASSES everyNewOccurrenceRuns, noRunOnOldSchedule and
// oneRunPerOccurrence.
// Before the fix, A's old job took the occurrence at t = 6 up to t = 12, and B
// then missed the one at t = 8; every 3, A also started a run at t = 3.

let t = 0;
let oldEvery = 0; // A's old pattern; 0 until chosen
let stored = 2; // automations.next_run_at
let claims = 0; // bitmask of claimed `next` values (bit next/2)
let aStale = true; // A's job still has the OLD pattern
let aDone = false; // A ticked at time t
let bDone = false; // B ticked at time t
let runsNow = 0; // runs started at time t
let oldRuns = 0; // runs started at a time only the OLD pattern has
let missedNew = 0; // NEW-pattern occurrences that started no run

const isOld = (x: number) => x > 0 && x % oldEvery === 0;
const isNew = (x: number) => x > 0 && x % 2 === 0;
const aDue = (x: number) => (aStale ? isOld(x) : isNew(x));
const bit = (n: number) => Math.pow(2, n / 2);
const claimed = (n: number) => Math.floor(claims / bit(n)) % 2 === 1;

const take = (next: number) => {
  if (stored >= next) return false;
  stored = next; // CAS from the value just read (atomic here)
  if (claimed(next)) return false;
  claims = claims + bit(next);
  return true;
};

export const oldPatternIsEvery6 = () => {
  if (oldEvery === 0) oldEvery = 6;
};
export const oldPatternIsEvery3 = () => {
  if (oldEvery === 0) oldEvery = 3;
};

export const advance = () => {
  if (oldEvery > 0 && t < 12 && (aDone || !aDue(t)) && (bDone || !isNew(t))) {
    if (isNew(t) && runsNow === 0) missedNew = missedNew + 1;
    t = t + 1;
    aDone = false;
    bDone = false;
    runsNow = 0;
  }
};
export const aTick = () => {
  if (oldEvery > 0 && !aDone && aDue(t)) {
    aDone = true;
    if (aStale) {
      // replaceStaleJob: the new job's first occurrence is after t.
      aStale = false;
    } else if (take(t + 2)) {
      runsNow = runsNow + 1;
      if (!isNew(t)) oldRuns = oldRuns + 1;
    }
  }
};
export const bTick = () => {
  if (oldEvery > 0 && !bDone && isNew(t)) {
    bDone = true;
    if (take(t + 2)) runsNow = runsNow + 1;
  }
};

export const noRunOnOldSchedule = () => oldRuns === 0;
export const everyNewOccurrenceRuns = () => missedNew === 0;
export const oneRunPerOccurrence = () => runsNow <= 1;

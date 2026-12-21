// Two server processes, one automation. The member edited the schedule on B
// (rescheduleAutomation runs on B only): B's croner job has the NEW pattern
// (every 2), A still holds its job with the OLD pattern (every 6), created
// at A's startup. B's recordNextRun wrote stored = 2 at t = 0.
// fire(): occurrenceTaken(stored, next) || !CAS(stored -> next) || !claim(next)
//
// Open issue: #680 (multi-instance only).
// Expected: FAILS everyNewOccurrenceRuns.

let t = 0;
let stored = 2; // automations.next_run_at
let claims = 0; // bitmask of claimed `next` values (bit next/2)
let aDone = false; // A ticked at time t
let bDone = false; // B ticked at time t
let oldRuns = 0; // runs started at a time only the OLD pattern has
let missedNew = 0; // NEW-pattern occurrences that started no run

const isOld = (x: number) => x > 0 && x % 6 === 0;
const isNew = (x: number) => x > 0 && x % 2 === 0;
const bit = (n: number) => Math.pow(2, n / 2);
const claimed = (n: number) => Math.floor(claims / bit(n)) % 2 === 1;

const take = (next: number) => {
  if (stored >= next) return false;
  stored = next; // CAS from the value just read (atomic here)
  if (claimed(next)) return false;
  claims = claims + bit(next);
  return true;
};

export const advance = () => {
  if (t < 12 && (aDone || !isOld(t)) && (bDone || !isNew(t))) {
    t = t + 1;
    aDone = false;
    bDone = false;
  }
};
export const aTick = () => {
  if (!aDone && isOld(t)) {
    aDone = true;
    if (take(t + 6) && !isNew(t)) oldRuns = oldRuns + 1;
  }
};
export const bTick = () => {
  if (!bDone && isNew(t)) {
    bDone = true;
    if (!take(t + 2)) missedNew = missedNew + 1;
  }
};

export const noRunOnOldSchedule = () => oldRuns === 0;
export const everyNewOccurrenceRuns = () => missedNew === 0;

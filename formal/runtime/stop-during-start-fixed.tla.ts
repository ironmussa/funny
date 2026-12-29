// agent-lifecycle.ts startAgentImpl vs stopAgentImpl after the fix of #666. A start is
// tracked (startsInFlight) until it handed its process to the orchestrator. A stop marks the
// tracked starts stopped and waits for them to settle before it asks the orchestrator to
// kill: a start ends at its next checkpoint without a process, and one already past its last
// checkpoint spawns, settles, and is then killed.
//
// Companion of stop-during-start.tla.ts, the protocol before the fix.
// Expected: PASSES stopHonoured. A stop that does not wait violates it.

let startPc: 'idle' | 'preparing' | 'launching' | 'ended' = 'idle';
let tracked = false;
let toldToStop = false;
let stopPc: 'idle' | 'waiting' | 'done' = 'idle';
let proc: 'none' | 'running' | 'killed' = 'none';

export const startBegin = () => {
  if (startPc === 'idle') {
    tracked = true;
    startPc = 'preparing';
  }
};
// The last checkpoint before the hand-off (the earlier ones only end the start sooner).
export const startCheckpoint = () => {
  if (startPc === 'preparing') {
    if (toldToStop) {
      tracked = false;
      startPc = 'ended';
    } else {
      startPc = 'launching';
    }
  }
};
export const startLaunch = () => {
  if (startPc === 'launching') {
    proc = 'running';
    tracked = false;
    startPc = 'ended';
  }
};

export const stopBegin = () => {
  if (stopPc === 'idle' && startPc !== 'idle') {
    if (tracked) toldToStop = true;
    stopPc = 'waiting';
  }
};
export const stopKill = () => {
  if (stopPc === 'waiting' && !tracked) {
    if (proc === 'running') proc = 'killed';
    stopPc = 'done';
  }
};

// A stop the user saw acknowledged must leave no agent running.
export const stopHonoured = () => !(stopPc === 'done' && proc === 'running');

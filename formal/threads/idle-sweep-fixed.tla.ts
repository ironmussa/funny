// idle-sweeper.ts sweep() after the fix of #666. The list still judges a sandbox idle once,
// but control.stop claims it with a guard in the same UPDATE (stillIdle in
// thread-sandbox-store.ts): the thread's agent is not active, and neither the thread nor the
// sandbox changed since the idle window began.
//
// An agent counts as started from the write of its thread. A message already sent to the
// machine whose thread is not written yet is not seen by the guard.
// Companion of idle-sweep.tla.ts, the protocol before the fix.
// Expected: PASSES noStopUnderRunningAgent and noStopRightAfterUse. Dropping the guard
// violates both.

let sandbox: 'running' | 'stopping' | 'stopped' = 'running';
let thread: 'completed' | 'running' = 'completed';
let usedSinceList = false; // thread.updated_at moved into the idle window
let listed = false;
let listedIdle = false;
let stoppedAfterUse = false;

export const sweepList = () => {
  if (!listed) {
    listed = true;
    listedIdle = thread !== 'running' && !usedSinceList;
  }
};
export const sweepStop = () => {
  if (listed && listedIdle) {
    const stillIdle = thread !== 'running' && !usedSinceList;
    if (sandbox === 'running' && stillIdle) {
      sandbox = 'stopping';
      stoppedAfterUse = usedSinceList;
    }
    listedIdle = false;
  }
};
export const providerStopped = () => {
  if (sandbox === 'stopping') sandbox = 'stopped';
};
export const followUpStartsAgent = () => {
  if (sandbox === 'running' && thread === 'completed') {
    thread = 'running';
    usedSinceList = true;
  }
};
export const agentEnds = () => {
  if (thread === 'running') thread = 'completed';
};

export const noStopUnderRunningAgent = () => !(thread === 'running' && sandbox !== 'running');
// A short turn that started and ended after the list keeps the sandbox up too.
export const noStopRightAfterUse = () => !stoppedAfterUse;

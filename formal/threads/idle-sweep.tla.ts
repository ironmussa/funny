// idle-sweeper.ts sweep(): list running sandboxes with their thread status once,
// then for each idle one call control.stop, which is a CAS on the SANDBOX row only
// (running -> stopping), never re-reading threads.status. Meanwhile a follow-up
// (postThreadFollowUp) reaches the still-running sandbox and starts the agent.
// Invariant: a sandbox is never stopped while its thread's agent runs.
//
// Fixed in #666 (commit 39c565f).
// Expected: FAILS noStopUnderRunningAgent (documents the pre-fix race).

let sandbox: 'running' | 'stopping' | 'stopped' = 'running';
let thread: 'completed' | 'running' = 'completed';
let listedIdle = false;
let listed = false;

export const sweepList = () => {
  if (!listed) {
    listed = true;
    listedIdle = thread !== 'running';
  }
};
export const sweepStop = () => {
  if (listed && listedIdle && sandbox === 'running') {
    sandbox = 'stopping';
    listedIdle = false;
  }
};
export const providerStopped = () => {
  if (sandbox === 'stopping') sandbox = 'stopped';
};
export const followUpStartsAgent = () => {
  if (sandbox === 'running' && thread === 'completed') thread = 'running';
};
export const noStopUnderRunningAgent = () => !(thread === 'running' && sandbox !== 'running');

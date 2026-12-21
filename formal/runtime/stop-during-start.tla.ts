// AgentLifecycleManager.startAgentImpl vs stopAgentImpl (no per-thread lock).
// start: transitionToRunning (await DB) -> runStartSequence awaits -> orchestrator.startAgent spawns.
// stop:  orchestrator.stopAgent kills activeAgents.get(id) (if any), emits agent:stopped,
//        router writes status 'stopped'.
//
// Fixed in #666 (commit f81d503).
// Expected: FAILS stopHonoured (documents the pre-fix race).

let startPc: 'idle' | 'preparing' | 'launched' = 'idle';
let stopPc: 'idle' | 'stopped' = 'idle';
let proc: 'none' | 'running' | 'killed' = 'none';
let status: 'completed' | 'running' | 'stopped' = 'completed';

// user message -> startAgentImpl up to the awaits of the start sequence
export const startBegin = () => {
  if (startPc === 'idle') {
    status = 'running';
    startPc = 'preparing';
  }
};
// after loadTooling / loadEnvironment / ... : launchAgent -> orchestrator.startAgent
export const startLaunch = () => {
  if (startPc === 'preparing') {
    proc = 'running';
    startPc = 'launched';
  }
};
// user clicks Stop (only offered while the thread shows running)
export const stop = () => {
  if (stopPc === 'idle' && status === 'running') {
    if (proc === 'running') proc = 'killed';
    status = 'stopped';
    stopPc = 'stopped';
  }
};
// A stop the user saw acknowledged must leave no agent running.
export const stopHonoured = () => !(stopPc === 'stopped' && proc === 'running');

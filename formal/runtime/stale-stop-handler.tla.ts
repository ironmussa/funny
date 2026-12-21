// agent-event-router 'agent:stopped' handler (async, not on the per-thread queue)
// vs a follow-up's startAgentImpl for the next run of the same thread.
// completedEmitted is per thread, cleared by clearRunState at the next start.
//
// Fixed in #666 (commit 55d5ea0).
// Expected: FAILS runOutcomeIsOwn (documents the pre-fix race).

let completedEmitted = false;
let status: 'running' | 'stopped' | 'completed' = 'running';
let hPc: 'idle' | 'readThread' | 'wroteStatus' | 'done' = 'idle';
let sPc: 'idle' | 'cleared' | 'running' | 'resulted' = 'idle';
let stopped = false;
let emittedForRun1: 'none' | 'stopped' | 'completed' = 'none';
let run1Suppressed = false;

export const userStop = () => {
  if (!stopped) {
    stopped = true;
    hPc = 'readThread';
  }
};
// handler: await expire..; await getThread(); transitionStatus(STOP)
export const hWrite = () => {
  if (hPc === 'readThread') {
    status = 'stopped';
    hPc = 'wroteStatus';
  }
};
// handler: await persistChangedFilesSummary (git diff); emitAgentCompleted(..., 'stopped')
export const hEmit = () => {
  if (hPc === 'wroteStatus') {
    if (!completedEmitted) {
      completedEmitted = true;
      if (sPc !== 'idle') emittedForRun1 = 'stopped';
    }
    hPc = 'done';
  }
};
// follow-up after Stop: startAgentImpl -> clearRunState
export const sClear = () => {
  if (stopped && sPc === 'idle') {
    completedEmitted = false;
    sPc = 'cleared';
  }
};
// transitionToRunning: await getThread; await updateThread(running); ... spawn
export const sRunning = () => {
  if (sPc === 'cleared') {
    status = 'running';
    sPc = 'running';
  }
};
// run 1's result: handleResult -> status completed -> emitAgentCompleted
export const sResult = () => {
  if (sPc === 'running') {
    status = 'completed';
    if (!completedEmitted) {
      completedEmitted = true;
      emittedForRun1 = 'completed';
    } else {
      run1Suppressed = true;
    }
    sPc = 'resulted';
  }
};
// The new run's completion is announced as its own, and not pre-empted by the old stop.
export const runOutcomeIsOwn = () => !(emittedForRun1 === 'stopped' || run1Suppressed);
// While the new run's agent runs, the stored status says running.
export const statusMatches = () => !(sPc === 'running' && hPc === 'done' && status === 'stopped');

// agent-event-router 'agent:stopped' handler vs a follow-up's start, after the fix of #666.
// clearRunState bumps the thread's run generation at each start. The stop notes the
// generation it ends before it kills (noteStopping), so a follow-up that starts during the
// kill is already a newer run. The handler asks supersededRun after each await and writes
// nothing once the generation moved; emitAgentCompleted asks again before the bus event.
// Here the stopped run is generation 0 and the follow-up's is 1.
//
// Companion of stale-stop-handler.tla.ts, the protocol before the fix.
// Expected: PASSES runOutcomeIsOwn and statusMatches. Dropping the checks violates them.

let generation = 0;
let completedEmitted = false;
let status: 'running' | 'stopped' | 'completed' = 'running';
let stopPc: 'idle' | 'killing' | 'readThread' | 'wroteStatus' | 'marked' | 'done' = 'idle';
let stopRun = -1; // the generation this stop ends
let startPc: 'idle' | 'cleared' | 'running' | 'resulted' = 'idle';
let busForRun1: 'none' | 'stopped' | 'completed' = 'none';
let run1Suppressed = false;

export const stopKill = () => {
  if (stopPc === 'idle') {
    stopRun = generation;
    stopPc = 'killing';
  }
};
export const stopEvent = () => {
  if (stopPc === 'killing') stopPc = 'readThread';
};
export const stopWrites = () => {
  if (stopPc === 'readThread') {
    if (generation === stopRun) {
      status = 'stopped';
      stopPc = 'wroteStatus';
    } else {
      stopPc = 'done';
    }
  }
};
// After the changed-files summary: emitAgentCompleted takes the marker...
export const stopMarks = () => {
  if (stopPc === 'wroteStatus') {
    if (generation === stopRun && !completedEmitted) {
      completedEmitted = true;
      stopPc = 'marked';
    } else {
      stopPc = 'done';
    }
  }
};
// ...and, after reading the project, puts the event on the bus.
export const stopEmits = () => {
  if (stopPc === 'marked') {
    if (generation === stopRun && startPc !== 'idle') busForRun1 = 'stopped';
    stopPc = 'done';
  }
};

// A follow-up, as soon as the stop began.
export const startClears = () => {
  if (stopPc !== 'idle' && startPc === 'idle') {
    generation = 1;
    completedEmitted = false;
    startPc = 'cleared';
  }
};
export const startRuns = () => {
  if (startPc === 'cleared') {
    status = 'running';
    startPc = 'running';
  }
};
export const startResults = () => {
  if (startPc === 'running') {
    status = 'completed';
    if (completedEmitted) {
      run1Suppressed = true;
    } else {
      completedEmitted = true;
      busForRun1 = 'completed';
    }
    startPc = 'resulted';
  }
};

// The new run's completion is announced as its own, and not pre-empted by the old stop.
export const runOutcomeIsOwn = () => !(busForRun1 === 'stopped' || run1Suppressed);
// While the new run's agent runs, the stored status says running.
export const statusMatches = () => !(startPc === 'running' && status === 'stopped');

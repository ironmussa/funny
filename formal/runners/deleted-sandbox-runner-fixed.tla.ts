// The server instance that deletes a sandbox runner, after the fix of #666:
//   - assertRunnerDataScope refuses a runner with no row (runnerIsRegistered) before it asks
//     which thread it is bound to (sandboxThreadOfRunner). Both read the row through
//     runnerCache, as two separate awaited reads.
//   - runnersDeleted clears runnerCache and ends the runner's session in one synchronous
//     step (onRunnersDeleted -> RunnerGrpcSessionRegistry.revoke), and operations-handler.ts
//     asks isActive again before it writes an answer.
// Assumes the cached row does not expire (30 s) between the two reads of one request.
//
// Another instance has no such step: see deleted-sandbox-runner-other-instance.tla.ts.
// Companion of deleted-sandbox-runner.tla.ts, the protocol before the fix.
// Expected: PASSES sandboxNeverGetsPat. Dropping the session check violates it.

let rowExists = true; // runners row, role = 'sandbox'
let cached = false; // runnerCache holds the row
let sessionActive = true;
let deletePc: 'idle' | 'rowGone' | 'done' = 'idle';
let ask: 'idle' | 'started' | 'registered' | 'allowed' | 'refused' = 'idle';
let patDelivered = false;

export const deleteRow = () => {
  if (deletePc === 'idle') {
    rowExists = false;
    deletePc = 'rowGone';
  }
};
export const endAccess = () => {
  if (deletePc === 'rowGone') {
    cached = false;
    sessionActive = false;
    deletePc = 'done';
  }
};

export const askToken = () => {
  if ((ask === 'idle' || ask === 'refused') && sessionActive) ask = 'started';
};
export const askRegistered = () => {
  if (ask === 'started') {
    const seen = cached || rowExists;
    if (seen) cached = true;
    ask = seen ? 'registered' : 'refused';
  }
};
export const askBoundThread = () => {
  if (ask === 'registered') {
    // Bound to a thread: touchesGithubSecret refuses. No row: taken for a general runner.
    const bound = cached || rowExists;
    ask = bound ? 'refused' : 'allowed';
  }
};
export const answer = () => {
  if (ask === 'allowed') {
    if (sessionActive) patDelivered = true;
    ask = 'refused';
  }
};

export const sandboxNeverGetsPat = () => !patDelivered;

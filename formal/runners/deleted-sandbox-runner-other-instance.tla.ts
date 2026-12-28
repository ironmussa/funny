// A sandbox runner whose stream is held by server instance 1 is deleted on instance 2.
// Instance 1 learns of it only from the policy version, which it reads at most once a
// second (versionSyncWindowMs). assertRunnerDataScope reads the runner twice:
// runnerIsRegistered, then sandboxThreadOfRunner. When the version is read again between
// them, the first read still sees the row and the second finds none, so the sandbox passes
// for a general runner; the session on instance 1 is still active, so the answer is sent.
//
// OPEN: reproduced on the real code by the `test.failing` in
// packages/server/src/__tests__/services/thread-sandbox-isolation.test.ts. One read of the
// row for both questions closes it. Then change this model to expect 'pass'.
// Expected: FAILS sandboxNeverGetsPat.

let rowExists = true;
let version = 0; // runner_policy_version
let known = 0; // the version instance 1 trusts
let cached = false; // instance 1's runnerCache holds the row
let deletePc: 'idle' | 'rowGone' | 'done' = 'idle';
let ask: 'started' | 'registered' | 'refused' = 'started';
let patDelivered = false;

// Instance 2: delete the row, then bump the version (invalidateRunnerScope).
export const deleteRow = () => {
  if (deletePc === 'idle') {
    rowExists = false;
    deletePc = 'rowGone';
  }
};
export const bumpVersion = () => {
  if (deletePc === 'rowGone') {
    version = 1;
    deletePc = 'done';
  }
};
// Instance 1: the version memo expired, and the next read syncs it and drops its caches.
export const syncVersion = () => {
  if (known < version) {
    known = version;
    cached = false;
  }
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
    if (!cached && !rowExists) patDelivered = true;
    ask = 'refused';
  }
};

export const sandboxNeverGetsPat = () => !patDelivered;

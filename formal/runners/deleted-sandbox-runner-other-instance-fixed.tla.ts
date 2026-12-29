// A sandbox runner deleted on another server instance while this one handles its request,
// after the fix: the scope check reads the row once, and a runner this process knew as a
// sandbox stays one for the handler's own read once the row is gone.
//
// It assumes knownSandboxes did not drop the runner between the check and the handler (it
// keeps the 5,000 read last). An answer decided before the deletion may still be sent.
// Companion of deleted-sandbox-runner-other-instance.tla.ts, the protocol before the fix.
// The GitHub token needs no invariant here: the check that refuses it has no second read to
// lose the row at. The handlers do, and that is what this model is about.
// Expected: PASSES sandboxNeverGetsHostSecret. Without knownSandbox
// in `handle` it violates sandboxNeverGetsHostSecret.

let rowExists = true;
let version = 0; // runner_policy_version
let known = 0; // the version instance 1 trusts
let cached = false; // instance 1's runnerCache holds the row
let deletePc: 'idle' | 'rowGone' | 'done' = 'idle';
let knownSandbox = false; // instance 1's knownSandboxes holds the runner
let ask: 'started' | 'scoped' | 'done' = 'started';
let hostSecretDelivered = false; // a project secret kept out of sandboxes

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

// assertRunnerDataScope: one read (registeredRunner) says that the runner exists and that it
// is a sandbox, so what it decides on is never half a row.
export const checkScope = () => {
  if (ask === 'started') {
    const seen = cached || rowExists;
    if (seen) {
      cached = true;
      knownSandbox = true;
    }
    ask = seen ? 'scoped' : 'done';
  }
};
// The handler of an operation a sandbox may ask (data:get_project_secrets) reads the runner
// again; with its row gone, sandboxThreadOfRunner answers what this process knew.
export const handle = () => {
  if (ask === 'scoped') {
    const sandbox = cached || rowExists || knownSandbox;
    if (!sandbox) hostSecretDelivered = true;
    ask = 'done';
  }
};

export const sandboxNeverGetsHostSecret = () => !hostSecretDelivered;

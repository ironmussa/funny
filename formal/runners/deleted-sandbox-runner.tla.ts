// runner-manager.removeRunner / removeRunnerForUser deletes the runners row but
// never closes the runner's live gRPC session (session-registry keeps it, the
// interceptor fixed principal.userId at stream open). data-scope then derives
// "is this a sandbox runner?" from the (now missing) row: sandboxThreadOfRunner
// -> null, so data:get_github_token (scope 'user', no projectId) passes refsScope
// and the handler returns the owner's PAT.
//
// Fixed in #666 (commit 52a6f00).
// Expected: FAILS sandboxNeverGetsPat (documents the pre-fix race).

let rowExists = true; // runners row, role = 'sandbox'
let sessionActive = true; // gRPC session in RunnerGrpcSessionRegistry
let machineAlive = true; // the sandbox VM (agent can drive the runner)
let patDelivered = false; // owner's PAT returned to the sandbox runner

// Owner/admin removes the runner from the Runners list (no machine teardown).
export const removeRunnerRow = () => {
  if (rowExists) rowExists = false;
};
// Sandbox teardown path: destroy machine first (thread-sandbox-control.destroy).
export const destroyMachine = () => {
  if (machineAlive) {
    machineAlive = false;
    sessionActive = false;
  }
};

export const dataGetGithubToken = () => {
  if (sessionActive && machineAlive && !patDelivered) {
    const boundThread = rowExists ? 't1' : null; // sandboxThreadOfRunner
    if (boundThread) return; // touchesGithubSecret -> refused
    // non-sandbox path: rule 'user' -> refsScope with no projects -> ok
    patDelivered = true;
  }
};

export const sandboxNeverGetsPat = () => !patDelivered;

// create-thread.ts: resolve+certify (policy version v) -> await remote.create
// -> await registry.register -> routingCache.remember(), which tags the entry
// with currentRunnerPolicyVersion() AT REMEMBER TIME (runner-resolver.ts
// cacheThreadRunner), not the version the route was certified at.
//
// Open issue: #678 (occurs on single instance; project<->runner isolation boundary).
// Expected: FAILS cachedRouteIsCurrentPolicy.

let access = true; // canRunnerAccessProject(r1, p) in the DB
let known = 0; // knownVersion on this instance
let create = 0; // 0 idle, 1 certified, 2 remembered
let certVersion = 0;
let cacheTag = -1; // threadRunnerCache entry tag; -1 = none
let revoked = 0;

export const certify = () => {
  if (create === 0 && access) {
    certVersion = known;
    create = 1;
  }
};
// Owner revokes the grant / re-pins the project while remote.create runs.
export const revoke = () => {
  if (revoked === 0) {
    access = false;
    known += 1;
    cacheTag = -1;
    revoked = 1;
  }
};
export const remember = () => {
  if (create === 1) {
    cacheTag = known;
    create = 2;
  }
};
// The cache entry counts as valid when its tag is the current version
// (cachedThreadRunner); it then wins over every other candidate.
export const cachedRouteIsCurrentPolicy = () => !(cacheTag !== -1 && cacheTag === known && !access);

// create-thread.ts / fork-thread.ts: read the policy version v
// (runner-adapters.ts resolveWith) -> select + certify the runner -> await the
// runner's answer -> await registry.register -> routingCache.remember(), which
// tags the entry with v (runner-resolver.ts cacheThreadRunner), not with the
// version current at remember time.
//
// Expected: PASSES cachedRouteIsCurrentPolicy. Tagging with `known` in
// `remember` violates it: readVersion -> certify -> revoke -> remember.

let access = true; // canRunnerAccessProject(r1, p) in the DB
let known = 0; // knownVersion on this instance
let create = 0; // 0 idle, 1 version read, 2 certified, 3 remembered
let certVersion = 0;
let cacheTag = -1; // threadRunnerCache entry tag; -1 = none
let revoked = 0;

export const readVersion = () => {
  if (create === 0) {
    certVersion = known;
    create = 1;
  }
};
export const certify = () => {
  if (create === 1 && access) {
    create = 2;
  }
};
// Owner revokes the grant / re-pins the project, at any point of the creation.
export const revoke = () => {
  if (revoked === 0) {
    access = false;
    known += 1;
    cacheTag = -1;
    revoked = 1;
  }
};
export const remember = () => {
  if (create === 2) {
    cacheTag = certVersion;
    create = 3;
  }
};
// The cache entry counts as valid when its tag is the current version
// (cachedThreadRunner); it then wins over every other candidate.
export const cachedRouteIsCurrentPolicy = () => !(cacheTag !== -1 && cacheTag === known && !access);

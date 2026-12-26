// runner-scope.ts on ONE instance, assuming the DB version bump always succeeds.
// Companion to scope-cache-bump.tla.ts: the DB version alone is then enough. The
// local epoch, which this model leaves out, is what covers a failed bump (#679).
//
// Expected: PASSES noStaleAllowServed.

let dbGrant = true; // project_runner_grants row for r1
let dbVersion = 0;
let known = 0; // knownVersion
let cacheVal = 0; // 0 none, 1 = "granted", 2 = "not granted"
let cacheTag = -1;
let w = 0; // 0 idle, 1 written, 2 cleared, 3 done
let r = 0; // 0 idle, 1 synced, 2 read rows, 3 done
let rTag = 0;
let rVal = 0;

export const wWrite = () => {
  if (w === 0) {
    dbGrant = false;
    w = 1;
  }
};
export const wClear = () => {
  if (w === 1) {
    cacheVal = 0;
    cacheTag = -1;
    w = 2;
  }
};
export const wBumpOk = () => {
  if (w === 2) {
    dbVersion += 1;
    known = dbVersion;
    w = 3;
  }
};

export const rSync = () => {
  if (r === 0) {
    if (dbVersion > known) known = dbVersion;
    rTag = dbVersion;
    r = 1;
  }
};
export const rRead = () => {
  if (r === 1) {
    rVal = dbGrant ? 1 : 2;
    r = 2;
  }
};
export const rSet = () => {
  if (r === 2) {
    cacheVal = rVal;
    cacheTag = rTag;
    r = 3;
  }
};

// A cache entry that `fresh()` accepts must match the DB (after both finished).
export const noStaleAllowServed = () =>
  !(w === 3 && r === 3 && cacheVal === 1 && cacheTag === known && !dbGrant);

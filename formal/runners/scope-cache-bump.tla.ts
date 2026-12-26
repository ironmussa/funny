// runner-scope.ts, one instance's cache and a second instance that changes the
// policy too. Writer: db write; invalidateRunnerScope = localEpoch += 1;
// clearLocal(); UPDATE version+1 (may fail: only logged). Reader
// (getProjectRunnerPolicy): epoch = localEpoch; version = sync(); read rows;
// policyCache.set(tag = version + epoch). fresh(): tag === known + epoch.
//
// Expected: PASSES noStaleAllowServed. Tagging without the epoch violates it
// (#679): rSync -> rRead -> wWrite -> wClear -> wBumpFail -> rSet.

let localGrant = true; // grant this instance revokes
let remoteGrant = true; // grant the other instance revokes
let dbVersion = 0;
let known = 0; // knownVersion
let epoch = 0; // localEpoch
let cacheLocal = false; // policyCache entry: the grants it holds
let cacheRemote = false;
let cacheTag = -1; // -1 = no entry
let w = 0; // 0 idle, 1 written, 2 cleared, 3 done
let o = 0; // other instance: 0 idle, 1 written, 2 done
let r = 0; // 0 idle, 1 epoch captured, 2 synced, 3 rows read
let reads = 0;
let rEpoch = 0;
let rTag = 0;
let rLocal = false;
let rRemote = false;

export const wWrite = () => {
  if (w === 0) {
    localGrant = false;
    w = 1;
  }
};
export const wClear = () => {
  if (w === 1) {
    epoch += 1;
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
export const wBumpFail = () => {
  if (w === 2) {
    w = 3;
  }
};

export const oWrite = () => {
  if (o === 0) {
    remoteGrant = false;
    o = 1;
  }
};
export const oBump = () => {
  if (o === 1) {
    dbVersion += 1;
    o = 2;
  }
};

export const rStart = () => {
  if (r === 0 && reads < 2) {
    rEpoch = epoch;
    reads += 1;
    r = 1;
  }
};
export const rSync = () => {
  if (r === 1) {
    if (dbVersion > known) {
      known = dbVersion;
      cacheTag = -1;
    }
    rTag = dbVersion + rEpoch;
    r = 2;
  }
};
export const rRead = () => {
  if (r === 2) {
    rLocal = localGrant;
    rRemote = remoteGrant;
    r = 3;
  }
};
export const rSet = () => {
  if (r === 3) {
    cacheLocal = rLocal;
    cacheRemote = rRemote;
    cacheTag = rTag;
    r = 0;
  }
};

// The next read syncs, then serves the entry when `fresh()` accepts it: it must
// not hold a grant whose revocation is done.
export const noStaleAllowServed = () =>
  !(
    dbVersion <= known &&
    cacheTag === known + epoch &&
    ((w === 3 && cacheLocal) || (o === 2 && cacheRemote))
  );

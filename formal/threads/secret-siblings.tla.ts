// Two concurrent funny_request_secret calls for the same name (service.ts create:
// reaskPending -> insertNew -> cancelSiblings). Each call: look for a pending row
// with the name, insert its own pending row, then cancel every OTHER pending row
// with the name. Invariant: while both calls are done, at least one request is pending.
//
// Fixed in #666 (commit 946a426).
// Expected: FAILS someCardOpen (documents the pre-fix race).

let aState: 'none' | 'pending' | 'cancelled' = 'none';
let bState: 'none' | 'pending' | 'cancelled' = 'none';
let aPc = 0; // 0 reask, 1 insert, 2 cancelSiblings, 3 done
let bPc = 0;
let aReused = false;
let bReused = false;

export const aReask = () => {
  if (aPc === 0) {
    if (bState === 'pending') {
      aReused = true;
      aPc = 3;
    } else {
      aPc = 1;
    }
  }
};
export const aInsert = () => {
  if (aPc === 1) {
    aState = 'pending';
    aPc = 2;
  }
};
export const aCancel = () => {
  if (aPc === 2) {
    if (bState === 'pending') bState = 'cancelled';
    aPc = 3;
  }
};
export const bReask = () => {
  if (bPc === 0) {
    if (aState === 'pending') {
      bReused = true;
      bPc = 3;
    } else {
      bPc = 1;
    }
  }
};
export const bInsert = () => {
  if (bPc === 1) {
    bState = 'pending';
    bPc = 2;
  }
};
export const bCancel = () => {
  if (bPc === 2) {
    if (aState === 'pending') aState = 'cancelled';
    bPc = 3;
  }
};
export const someCardOpen = () =>
  !(aPc === 3 && bPc === 3) || aState === 'pending' || bState === 'pending';

// secret-requests/service.ts create() after the fix of #666: the whole ask (reaskPending ->
// insertNew -> cancelSiblings) is one turn of a queue in the process (oneCreateAtATime), so
// the second ask for a name finds the first one's pending row and reuses it.
//
// One server process: the queue does not order the asks of two of them.
// Companion of secret-siblings.tla.ts, the protocol before the fix.
// Expected: PASSES someCardOpen. Dropping the queue violates it.

let aState: 'none' | 'pending' | 'cancelled' = 'none';
let bState: 'none' | 'pending' | 'cancelled' = 'none';
let turn: 'free' | 'A' | 'B' = 'free';
let aPc = 0; // 0 reask, 1 insert, 2 cancelSiblings, 3 done
let bPc = 0;

export const aReask = () => {
  if (aPc === 0 && turn === 'free') {
    if (bState === 'pending') {
      aPc = 3;
    } else {
      turn = 'A';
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
    turn = 'free';
  }
};
export const bReask = () => {
  if (bPc === 0 && turn === 'free') {
    if (aState === 'pending') {
      bPc = 3;
    } else {
      turn = 'B';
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
    turn = 'free';
  }
};
export const someCardOpen = () =>
  !(aPc === 3 && bPc === 3) || aState === 'pending' || bState === 'pending';

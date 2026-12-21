// thread-message-service.ts send(): limitRefusal reads listHeld(receiver).length,
// then (after sandboxThreadOfRunner) store.insert. Three concurrent sends to one
// receiver that holds MAX-1 messages (MAX scaled to 3 here).
//
// Fixed in #666 (commit f2d77c0).
// Expected: FAILS capHolds (documents the pre-fix race).

const MAX = 3;
let held = 2;
let pcA = 0;
let pcB = 0;
let pcC = 0; // 0 check, 1 insert, 2 done

export const aCheck = () => {
  if (pcA === 0) pcA = held < MAX ? 1 : 2;
};
export const aInsert = () => {
  if (pcA === 1) {
    held += 1;
    pcA = 2;
  }
};
export const bCheck = () => {
  if (pcB === 0) pcB = held < MAX ? 1 : 2;
};
export const bInsert = () => {
  if (pcB === 1) {
    held += 1;
    pcB = 2;
  }
};
export const cCheck = () => {
  if (pcC === 0) pcC = held < MAX ? 1 : 2;
};
export const cInsert = () => {
  if (pcC === 1) {
    held += 1;
    pcC = 2;
  }
};
export const capHolds = () => held <= MAX;

// thread-sandbox-service.ts BEFORE the fix of #681: a request for a sandbox read the row and
// refused an ACTIVE one, then store.put = DELETE row + INSERT row (two statements, keyed by
// threadId only); later the provisioner creates a machine and patches sandboxId on
// "the" row by threadId. Two retries (two server processes) for one failed thread.
// Invariant: every machine created is the one the stored row names (none leaked).
//
// Fixed in #681: sandbox-put-fixed.tla.ts models the conditional put and the writes scoped
// by generation (regression tests in packages/server/src/__tests__/services/thread-sandboxes).
// Expected: FAILS noLeakedMachine.

let row: 'failed' | 'A' | 'B' | 'none' = 'failed';
let pcA = 0;
let pcB = 0; // 0 check, 1 delete, 2 insert, 3 createMachine, 4 done
let machines = 0; // machines created
let tracked = 0; // machines the row names (0 or 1)
const active = () => row === 'A' || row === 'B';

export const aCheck = () => {
  if (pcA === 0) pcA = active() ? 4 : 1;
};
export const aDelete = () => {
  if (pcA === 1) {
    row = 'none';
    pcA = 2;
  }
};
export const aInsert = () => {
  if (pcA === 2 && row === 'none') {
    row = 'A';
    tracked = 0;
    pcA = 3;
  }
};
export const aMachine = () => {
  if (pcA === 3) {
    machines += 1;
    if (row !== 'none') tracked = 1;
    pcA = 4;
  }
};
export const bCheck = () => {
  if (pcB === 0) pcB = active() ? 4 : 1;
};
export const bDelete = () => {
  if (pcB === 1) {
    row = 'none';
    pcB = 2;
  }
};
export const bInsert = () => {
  if (pcB === 2 && row === 'none') {
    row = 'B';
    tracked = 0;
    pcB = 3;
  }
};
export const bMachine = () => {
  if (pcB === 3) {
    machines += 1;
    if (row !== 'none') tracked = 1;
    pcB = 4;
  }
};
export const noLeakedMachine = () => machines <= tracked;

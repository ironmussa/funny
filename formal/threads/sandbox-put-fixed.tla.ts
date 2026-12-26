// thread-sandbox-service.ts after the fix of #681. enqueue reads the row, then store.put
// records the request as ONE conditional write: only if the stored row is still inactive and
// of the generation that was read. The attempt of a recorded request creates its machine and
// stores sandboxId only on the row of its own generation; when no row matched, it destroys
// the machine. A request may be cancelled (its row fails) while its attempt still runs, so
// the other one can replace it. A failed row that names a machine frees it before it is
// replaced (freeDeadMachine), and an attempt whose own row failed destroys its machine.
// Two requests (two server processes) for one failed thread.
// Invariant: a machine whose attempt is over is the one the stored row names (none leaked).
//
// Companion of sandbox-put.tla.ts, the protocol before the fix.
// Expected: PASSES noLeakedMachine.

type Pc = 'read' | 'put' | 'create' | 'store' | 'ready' | 'done';

let state: 'failed' | 'active' = 'failed';
let generation = 0;
let named: 'none' | 'A' | 'B' = 'none'; // the machine the row names
let cancels = 0;

let pcA: Pc = 'read';
let readA = 0; // the generation A read; its own is readA + 1
let machineA = false;

let pcB: Pc = 'read';
let readB = 0;
let machineB = false;

export const cancel = () => {
  if (state === 'active' && cancels < 1) {
    state = 'failed';
    cancels += 1;
  }
};

export const aRead = () => {
  if (pcA === 'read') {
    readA = generation;
    pcA = state === 'active' ? 'done' : 'put';
  }
};
export const aPut = () => {
  if (pcA === 'put') {
    if (state === 'failed' && generation === readA) {
      if (named === 'B') machineB = false;
      state = 'active';
      generation = readA + 1;
      named = 'none';
      pcA = 'create';
    } else {
      pcA = 'done';
    }
  }
};
export const aCreate = () => {
  if (pcA === 'create') {
    machineA = true;
    pcA = 'store';
  }
};
export const aStore = () => {
  if (pcA === 'store') {
    if (generation === readA + 1) {
      named = 'A';
      pcA = 'ready';
    } else {
      machineA = false;
      pcA = 'done';
    }
  }
};
export const aReady = () => {
  if (pcA === 'ready') {
    if (generation !== readA + 1 || state !== 'active') {
      machineA = false;
      if (generation === readA + 1) named = 'none';
    }
    pcA = 'done';
  }
};

export const bRead = () => {
  if (pcB === 'read') {
    readB = generation;
    pcB = state === 'active' ? 'done' : 'put';
  }
};
export const bPut = () => {
  if (pcB === 'put') {
    if (state === 'failed' && generation === readB) {
      if (named === 'A') machineA = false;
      state = 'active';
      generation = readB + 1;
      named = 'none';
      pcB = 'create';
    } else {
      pcB = 'done';
    }
  }
};
export const bCreate = () => {
  if (pcB === 'create') {
    machineB = true;
    pcB = 'store';
  }
};
export const bStore = () => {
  if (pcB === 'store') {
    if (generation === readB + 1) {
      named = 'B';
      pcB = 'ready';
    } else {
      machineB = false;
      pcB = 'done';
    }
  }
};
export const bReady = () => {
  if (pcB === 'ready') {
    if (generation !== readB + 1 || state !== 'active') {
      machineB = false;
      if (generation === readB + 1) named = 'none';
    }
    pcB = 'done';
  }
};

export const noLeakedMachine = () =>
  (pcA !== 'done' || !machineA || named === 'A') && (pcB !== 'done' || !machineB || named === 'B');

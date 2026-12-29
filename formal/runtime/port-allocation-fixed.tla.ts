// core/src/ports/index.ts after the fix of #666: the port step (read the siblings' ports,
// probe candidates, write this worktree's) runs one setup at a time in the process
// (onePortStepAtATime). Two runner processes on one machine are not covered by that queue.
//
// Companion of port-allocation.tla.ts, the protocol before the fix.
// Expected: PASSES distinctPorts. Dropping the queue violates it.

let envA = 0;
let envB = 0; // port written for each worktree (0 = none yet)
let exclA = 0;
let exclB = 0; // port excluded by the sibling scan (0 = none)
let pcA: 'idle' | 'probing' | 'done' = 'idle';
let pcB: 'idle' | 'probing' | 'done' = 'idle';
let step: 'free' | 'A' | 'B' = 'free'; // whose turn holds portStepTail
const BASE = 3000;
const pick = (excl: number) => (excl === BASE ? BASE + 1 : BASE); // nothing listens: probe succeeds

export const aCollect = () => {
  if (pcA === 'idle' && step === 'free') {
    step = 'A';
    exclA = envB;
    pcA = 'probing';
  }
};
export const aProbed = () => {
  if (pcA === 'probing') {
    envA = pick(exclA);
    pcA = 'done';
    step = 'free';
  }
};
export const bCollect = () => {
  if (pcB === 'idle' && step === 'free') {
    step = 'B';
    exclB = envA;
    pcB = 'probing';
  }
};
export const bProbed = () => {
  if (pcB === 'probing') {
    envB = pick(exclB);
    pcB = 'done';
    step = 'free';
  }
};

export const distinctPorts = () => !(pcA === 'done' && pcB === 'done' && envA === envB);

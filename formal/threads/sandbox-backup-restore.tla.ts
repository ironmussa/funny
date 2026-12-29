// The copy of a sandbox thread's work on GitHub, across machines that are lost and replaced.
// Each copy replaces the one before, so an agent that works in a checkout without the copied
// work destroys the only copy at its next backup.
//
// A new machine starts its agent only after the copy was put back, or after GitHub answered
// that there is none. A restore that fails for another reason fails the setup, and the next
// message tries again with the copy. The invariant rests on that: an agent started after an
// unanswered restore violates it.
// Leaves out a push of the old machine that is still under way when the new one starts: the
// old runner's access ends first, so it cannot begin another.
// Expected: PASSES copyKeepsTheWork.

let copy: 'none' | 'work' | 'overwritten' = 'none';
let machine: 'none' | 'cloned' | 'base' | 'work' = 'none';
let agent = false;
let everRan = false;

export const firstMessage = () => {
  if (!everRan && machine === 'none') {
    machine = 'base';
    agent = true;
    everRan = true;
  }
};
export const agentWorks = () => {
  // The first work of the thread; work done after a restore is on top of the restored one.
  if (agent && copy === 'none') machine = 'work';
};
export const backup = () => {
  if (agent) {
    if (machine === 'work') copy = 'work';
    else if (copy === 'work') copy = 'overwritten';
  }
};
export const machineLost = () => {
  if (machine !== 'none') {
    machine = 'none';
    agent = false;
  }
};
export const messageAfterLoss = () => {
  if (everRan && machine === 'none') machine = 'cloned';
};
export const restoreFindsCopy = () => {
  if (machine === 'cloned' && copy !== 'none') {
    machine = 'work';
    agent = true;
  }
};
export const restoreFindsNone = () => {
  if (machine === 'cloned' && copy === 'none') {
    machine = 'base';
    agent = true;
  }
};
export const restoreFails = () => {
  if (machine === 'cloned') machine = 'none';
};

export const copyKeepsTheWork = () => copy !== 'overwritten';

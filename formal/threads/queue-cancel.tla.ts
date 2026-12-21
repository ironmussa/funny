// message-queue-repository.ts: dequeue = peek then delete (no row-count check);
// cancel = select then delete, answers true. Invariant: a message the owner was
// told was cancelled is never delivered to the agent.
//
// Fixed in #666 (commit fa92899).
// Expected: FAILS cancelledNeverDelivered (documents the pre-fix race).

let inQueue = true;
let peeked = false;
let delivered = false;
let cancelSaw = false;
let cancelledOk = false;
let dqDone = false;
let cDone = false;

export const dqPeek = () => {
  if (!peeked && !dqDone) {
    if (inQueue) peeked = true;
    else dqDone = true;
  }
};
export const dqDelete = () => {
  if (peeked && !dqDone) {
    inQueue = false;
    delivered = true;
    dqDone = true;
  }
};
export const cSelect = () => {
  if (!cancelSaw && !cDone) {
    if (inQueue) cancelSaw = true;
    else cDone = true;
  }
};
export const cDelete = () => {
  if (cancelSaw && !cDone) {
    inQueue = false;
    cancelledOk = true;
    cDone = true;
  }
};
export const cancelledNeverDelivered = () => !(cancelledOk && delivered);

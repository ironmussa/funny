// message-queue-repository.ts after the fix of #666: dequeue peeks the head and takes it
// with DELETE … RETURNING, looking at the queue again when the delete matched no row; cancel
// is one conditional DELETE that answers true only when it removed the row. Two dequeues
// and one cancel of a single queued message.
//
// Companion of queue-cancel.tla.ts, the protocol before the fix.
// Expected: PASSES cancelledNeverDelivered and deliveredOnce. A dequeue that ignores the
// row count violates both.

let inQueue = true;
let deliveries = 0;
let cancelledOk = false;
let cancelDone = false;
let pcA: 'peek' | 'delete' | 'done' = 'peek';
let pcB: 'peek' | 'delete' | 'done' = 'peek';

export const aPeek = () => {
  if (pcA === 'peek') pcA = inQueue ? 'delete' : 'done';
};
export const aDelete = () => {
  if (pcA === 'delete') {
    pcA = inQueue ? 'done' : 'peek';
    if (inQueue) deliveries += 1;
    inQueue = false;
  }
};
export const bPeek = () => {
  if (pcB === 'peek') pcB = inQueue ? 'delete' : 'done';
};
export const bDelete = () => {
  if (pcB === 'delete') {
    pcB = inQueue ? 'done' : 'peek';
    if (inQueue) deliveries += 1;
    inQueue = false;
  }
};
export const cancel = () => {
  if (!cancelDone) {
    cancelledOk = inQueue;
    inQueue = false;
    cancelDone = true;
  }
};

export const cancelledNeverDelivered = () => !(cancelledOk && deliveries > 0);
export const deliveredOnce = () => deliveries <= 1;

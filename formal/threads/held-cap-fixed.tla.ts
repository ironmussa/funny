// thread-message-service.ts send() after the fix of #666: the count of held messages and the
// insert are one turn of a queue in the process (oneSendAtATime), so a send counts what the
// one before it stored. Three sends to a receiver that holds MAX - 1 messages (MAX scaled
// to 3 here).
//
// One server process: the queue does not order the sends of two of them.
// Companion of held-cap.tla.ts, the protocol before the fix.
// Expected: PASSES capHolds. Dropping the queue violates it.

const MAX = 3;
let held = 2;
let turn: 'free' | 'A' | 'B' | 'C' = 'free';
let pcA = 0;
let pcB = 0;
let pcC = 0; // 0 check, 1 insert, 2 done

export const aCheck = () => {
  if (pcA === 0 && turn === 'free') {
    pcA = held < MAX ? 1 : 2;
    if (held < MAX) turn = 'A';
  }
};
export const aInsert = () => {
  if (pcA === 1) {
    held += 1;
    pcA = 2;
    turn = 'free';
  }
};
export const bCheck = () => {
  if (pcB === 0 && turn === 'free') {
    pcB = held < MAX ? 1 : 2;
    if (held < MAX) turn = 'B';
  }
};
export const bInsert = () => {
  if (pcB === 1) {
    held += 1;
    pcB = 2;
    turn = 'free';
  }
};
export const cCheck = () => {
  if (pcC === 0 && turn === 'free') {
    pcC = held < MAX ? 1 : 2;
    if (held < MAX) turn = 'C';
  }
};
export const cInsert = () => {
  if (pcC === 1) {
    held += 1;
    pcC = 2;
    turn = 'free';
  }
};
export const capHolds = () => held <= MAX;

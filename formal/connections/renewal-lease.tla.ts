// Two processes renew one OAuth sign-in whose refresh token works once: a user's GitHub
// connection (two servers) or a member's MCP sign-in (two runners). The one that takes the
// lease asks; the result is stored only by the holder of the lease, and the lease lapses.
//
// A sign-in may end only when the tokens the provider granted were really lost: their
// process died before it stored them, or the answer never arrived. No code can avoid those.
// Assumes that a lease (30 s) lapses only once its holder is dead: a request to the provider
// ends after 10 s. The invariant rests on that and on the lease itself: a lease that lapses
// under a live holder, or a renewal without one, violates it.
// Expected: PASSES endsOnlyWhenTokensWereLost.

let row: 'active' | 'ended' = 'active';
let lease: 'free' | 'a' | 'b' = 'free';
let spent = false; // the provider took the stored refresh token and granted new tokens
let stored = false; // the new tokens are in the row
let answerLost = false;
let pcA: 'idle' | 'asking' | 'granted' | 'done' | 'dead' = 'idle';
let pcB: 'idle' | 'asking' | 'granted' | 'done' | 'dead' = 'idle';

export const aTake = () => {
  if (pcA === 'idle' && row === 'active' && !stored && lease === 'free') {
    lease = 'a';
    pcA = 'asking';
  }
};
export const aGranted = () => {
  if (pcA === 'asking' && !spent) {
    spent = true;
    pcA = 'granted';
  }
};
export const aRefused = () => {
  if (pcA === 'asking' && spent) {
    if (lease === 'a') {
      row = 'ended';
      lease = 'free';
    }
    pcA = 'done';
  }
};
export const aUnreachable = () => {
  if (pcA === 'asking') {
    if (lease === 'a') lease = 'free';
    pcA = 'idle';
  }
};
export const aAnswerLost = () => {
  if (pcA === 'asking' && !spent) {
    spent = true;
    answerLost = true;
    if (lease === 'a') lease = 'free';
    pcA = 'idle';
  }
};
export const aStore = () => {
  if (pcA === 'granted') {
    if (lease === 'a') {
      stored = true;
      lease = 'free';
    }
    pcA = 'done';
  }
};
export const aDies = () => {
  if (pcA === 'asking' || pcA === 'granted') {
    if (pcA === 'granted') answerLost = true;
    pcA = 'dead';
  }
};
export const aLeaseLapses = () => {
  if (lease === 'a' && pcA === 'dead') lease = 'free';
};

export const bTake = () => {
  if (pcB === 'idle' && row === 'active' && !stored && lease === 'free') {
    lease = 'b';
    pcB = 'asking';
  }
};
export const bGranted = () => {
  if (pcB === 'asking' && !spent) {
    spent = true;
    pcB = 'granted';
  }
};
export const bRefused = () => {
  if (pcB === 'asking' && spent) {
    if (lease === 'b') {
      row = 'ended';
      lease = 'free';
    }
    pcB = 'done';
  }
};
export const bUnreachable = () => {
  if (pcB === 'asking') {
    if (lease === 'b') lease = 'free';
    pcB = 'idle';
  }
};
export const bAnswerLost = () => {
  if (pcB === 'asking' && !spent) {
    spent = true;
    answerLost = true;
    if (lease === 'b') lease = 'free';
    pcB = 'idle';
  }
};
export const bStore = () => {
  if (pcB === 'granted') {
    if (lease === 'b') {
      stored = true;
      lease = 'free';
    }
    pcB = 'done';
  }
};
export const bDies = () => {
  if (pcB === 'asking' || pcB === 'granted') {
    if (pcB === 'granted') answerLost = true;
    pcB = 'dead';
  }
};
export const bLeaseLapses = () => {
  if (lease === 'b' && pcB === 'dead') lease = 'free';
};

export const endsOnlyWhenTokensWereLost = () => row !== 'ended' || answerLost;

// One process renews a user's GitHub connection while another one still uses the old access
// token, which it read earlier. GitHub ends the old token when it grants the new one, so the
// second process may get a 401 before the first has stored the new tokens. tokenRefused then
// found the old token's hash in the row and ended the connection; the renewal, whose lease
// went with it, could not store what GitHub granted. The user had to connect again.
//
// The user revokes nothing here, so nothing may end the connection.
// Before the fix (see refused-old-token-fixed.tla.ts). Expected: FAILS connectionSurvives.

let row: 'active' | 'revoked' = 'active';
let rowToken: 'old' | 'new' | 'none' = 'old';
let leased = false;
let oldWorks = true; // at GitHub
let renewal: 'idle' | 'asking' | 'granted' | 'done' = 'idle';
let user: 'using' | 'refused' | 'done' = 'using';

export const takeLease = () => {
  if (renewal === 'idle') {
    leased = true;
    renewal = 'asking';
  }
};
export const githubGrants = () => {
  if (renewal === 'asking') {
    oldWorks = false;
    renewal = 'granted';
  }
};
export const storeRenewed = () => {
  if (renewal === 'granted') {
    if (leased && row === 'active') {
      rowToken = 'new';
      leased = false;
    }
    renewal = 'done';
  }
};
export const useOldToken = () => {
  if (user === 'using') user = oldWorks ? 'done' : 'refused';
};
export const tokenRefused = () => {
  if (user === 'refused') {
    if (row === 'active' && rowToken === 'old') {
      row = 'revoked';
      rowToken = 'none';
      leased = false;
    }
    user = 'done';
  }
};

export const connectionSurvives = () => row === 'active';

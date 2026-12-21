// setupWorktree for two worktrees of one project at once (core/src/ports/index.ts):
// collectSiblingPorts reads siblings' .env (sync), allocatePorts awaits a listen/close
// probe per candidate, and the .env with the chosen port is written only afterwards.
//
// Fixed in #666 (commit 89e9db3).
// Expected: FAILS distinctPorts (documents the pre-fix race).

let envA = 0;
let envB = 0; // port written in each worktree's .env (0 = none yet)
let exclA = 0;
let exclB = 0; // port excluded from the sibling scan (0 = none)
let pcA: 'idle' | 'probing' | 'done' = 'idle';
let pcB: 'idle' | 'probing' | 'done' = 'idle';
let gotA = 0;
let gotB = 0;
const BASE = 3000;
const pick = (excl: number) => (excl === BASE ? BASE + 1 : BASE); // nothing listens: probe succeeds

export const aCollect = () => {
  if (pcA === 'idle') {
    exclA = envB;
    pcA = 'probing';
  }
};
export const aProbed = () => {
  if (pcA === 'probing') {
    gotA = pick(exclA);
    envA = gotA;
    pcA = 'done';
  }
};
export const bCollect = () => {
  if (pcB === 'idle') {
    exclB = envA;
    pcB = 'probing';
  }
};
export const bProbed = () => {
  if (pcB === 'probing') {
    gotB = pick(exclB);
    envB = gotB;
    pcB = 'done';
  }
};

export const distinctPorts = () => !(pcA === 'done' && pcB === 'done' && gotA === gotB);

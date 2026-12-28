// Two AgentOrchestrator.startAgent calls for one thread that wait for the same kill, after
// the fix: when its kill ends, a start asks the map again and kills what another start put
// there meanwhile, until nothing lives; only then does it spawn, with no await in between.
//
// The later start wins; the earlier one's process ends as it would for any replacement.
// Companion of orch-overlapping-starts.tla.ts, the protocol before the fix.
// Expected: PASSES noOrphan. Spawning without asking the map again violates it.

type Proc = 'none' | 'p0' | 'p1' | 'p2';
let active: Proc = 'p0';
let p1: 'unborn' | 'running' | 'dead' = 'unborn';
let p2: 'unborn' | 'running' | 'dead' = 'unborn';
let pcA: 'idle' | 'killing' | 'done' = 'idle';
let pcB: 'idle' | 'killing' | 'done' = 'idle';
let targetA: Proc = 'none';
let targetB: Proc = 'none';

export const aKill = () => {
  if (pcA === 'idle' && active !== 'none') {
    targetA = active;
    pcA = 'killing';
  }
};
export const aAfterKill = () => {
  if (pcA === 'killing') {
    if (targetA === 'p2') p2 = 'dead';
    if (active === targetA) active = 'none';
    // The loop asks the map again; nothing is awaited between that and the spawn.
    if (active !== 'none') targetA = active;
    else {
      active = 'p1';
      p1 = 'running';
      pcA = 'done';
    }
  }
};
export const bKill = () => {
  if (pcB === 'idle' && active !== 'none') {
    targetB = active;
    pcB = 'killing';
  }
};
export const bAfterKill = () => {
  if (pcB === 'killing') {
    if (targetB === 'p1') p1 = 'dead';
    if (active === targetB) active = 'none';
    // The loop asks the map again; nothing is awaited between that and the spawn.
    if (active !== 'none') targetB = active;
    else {
      active = 'p2';
      p2 = 'running';
      pcB = 'done';
    }
  }
};

export const noOrphan = () =>
  !(p1 === 'running' && active !== 'p1') && !(p2 === 'running' && active !== 'p2');

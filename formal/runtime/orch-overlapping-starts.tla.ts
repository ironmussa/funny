// Two AgentOrchestrator.startAgent calls for one thread, both past `const existing = …` while
// the same process p0 is being killed (killForRestart). The guard after the kill only protects
// the map entry: each start then goes on to spawn, so the second one's process replaces the
// first one's, which keeps running untracked.
//
// Its callers normally keep this from happening (messaging.ts queues a follow-up while
// isAgentStarting), so it needs two starts decided before either is tracked.
// The protocol before the fix, which looks at the map again after the kill: see
// orch-overlapping-starts-fixed.tla.ts.
// Expected: FAILS noOrphan.

let active: 'none' | 'p0' | 'p1' | 'p2' = 'p0';
let p1: 'unborn' | 'running' = 'unborn';
let p2: 'unborn' | 'running' = 'unborn';
let pcA: 'idle' | 'killing' | 'done' = 'idle';
let pcB: 'idle' | 'killing' | 'done' = 'idle';

export const aKill = () => {
  if (pcA === 'idle' && active === 'p0') pcA = 'killing';
};
export const aSpawn = () => {
  if (pcA === 'killing') {
    active = 'p1';
    p1 = 'running';
    pcA = 'done';
  }
};
export const bKill = () => {
  if (pcB === 'idle' && active === 'p0') pcB = 'killing';
};
export const bSpawn = () => {
  if (pcB === 'killing') {
    active = 'p2';
    p2 = 'running';
    pcB = 'done';
  }
};

export const noOrphan = () =>
  !(p1 === 'running' && active !== 'p1') && !(p2 === 'running' && active !== 'p2');

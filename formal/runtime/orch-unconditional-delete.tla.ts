// AgentOrchestrator.stopAgent vs startAgent's kill+respawn path.
// Both delete activeAgents[threadId] after `await proc.kill()` without checking
// that the entry is still the proc they killed (reapIdleAgent does check).
//
// Fixed in #666 (commits 2e2e015, 56c3855).
// Expected: FAILS noOrphan (documents the pre-fix race).

let active: 'none' | 'p0' | 'p1' = 'p0';
let p0: 'running' | 'dead' = 'running';
let p1: 'unborn' | 'running' | 'dead' = 'unborn';
let stopPc: 'idle' | 'killing' | 'done' = 'idle';
let startPc: 'idle' | 'killing' | 'done' = 'idle';

// stopAgent: proc = activeAgents.get(id); manuallyStopped.add; await proc.kill()
export const stopKill = () => {
  if (stopPc === 'idle' && active !== 'none') {
    stopPc = 'killing';
    if (active === 'p0') p0 = 'dead';
  }
};
// ...after the await: activeAgents.delete(id) (unconditional)
export const stopDelete = () => {
  if (stopPc === 'killing') {
    active = 'none';
    stopPc = 'done';
  }
};

// startAgent: existing = activeAgents.get(id) = p0, not exited yet -> await existing.kill()
export const startKill = () => {
  if (startPc === 'idle' && active === 'p0') {
    startPc = 'killing';
    p0 = 'dead';
  }
};
// ...after the await: activeAgents.delete(id); startFresh -> wireProcessHandlers sets p1
export const startSpawn = () => {
  if (startPc === 'killing') {
    active = 'p1';
    p1 = 'running';
    startPc = 'done';
  }
};
// p1's exit handler: removes itself only if it is the active one; a stale exit is ignored.
export const p1Exit = () => {
  if (p1 === 'running' && active !== 'p1') {
    // still runs: nobody kills it
  }
};

// A live agent process must be tracked (else its messages are dropped as
// "stale" and nothing can ever stop it).
export const noOrphan = () => !(p1 === 'running' && active !== 'p1');

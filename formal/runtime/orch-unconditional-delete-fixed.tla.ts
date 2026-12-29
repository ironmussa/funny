// AgentOrchestrator.stopAgent vs startAgent's kill + respawn after the fix of #666: after
// `await proc.kill()` each removes the thread's entry only while it still names the process
// it killed. A stop whose process was replaced during the kill leaves the new one alone and
// reports nothing; a process that exited during the kill already removed its own entry, and
// that stop is still reported.
//
// ONE start and one stop. Two starts that overlap during the same kill are a separate
// case: see orch-overlapping-starts-fixed.tla.ts.
// Companion of orch-unconditional-delete.tla.ts, the protocol before the fix.
// Expected: PASSES noOrphan and stopIsReported. An unconditional delete violates noOrphan.

type Proc = 'none' | 'p0' | 'p1';
let active: Proc = 'p0';
let p0: 'running' | 'dead' = 'running';
let p1: 'unborn' | 'running' | 'dead' = 'unborn';
let stopPc: 'idle' | 'killing' | 'done' = 'idle';
let stopTarget: Proc = 'none';
let stopReported = false; // 'agent:stopped' emitted
let startPc: 'idle' | 'killing' | 'done' = 'idle';

export const stopKill = () => {
  if (stopPc === 'idle' && active !== 'none') {
    stopTarget = active;
    if (active === 'p0') p0 = 'dead';
    if (active === 'p1') p1 = 'dead';
    stopPc = 'killing';
  }
};
export const stopDelete = () => {
  if (stopPc === 'killing') {
    // (activeAgents.get(id) ?? proc) === proc
    if (active === stopTarget || active === 'none') {
      active = 'none';
      stopReported = true;
    }
    stopPc = 'done';
  }
};

export const startKill = () => {
  if (startPc === 'idle' && active === 'p0') {
    p0 = 'dead';
    startPc = 'killing';
  }
};
export const startSpawn = () => {
  if (startPc === 'killing') {
    active = 'p1';
    p1 = 'running';
    startPc = 'done';
  }
};

// A process's exit handler removes the entry only when it is its own.
export const p0Exit = () => {
  if (p0 === 'dead' && active === 'p0') active = 'none';
};
export const p1Exit = () => {
  if (p1 === 'dead' && active === 'p1') active = 'none';
};

// A live agent process must be tracked, or nothing can ever stop it.
export const noOrphan = () => !(p1 === 'running' && active !== 'p1');
// A stop that ended the thread's agent says so.
export const stopIsReported = () => !(stopPc === 'done' && active === 'none' && !stopReported);

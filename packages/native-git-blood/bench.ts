// Parity and speed against @funny/native-git: bun bench.ts <repo>
import { execFileSync } from 'child_process';

import rust from '../native-git/index.js';
import blood from './index.js';

const cwd = process.argv[2] ?? process.cwd();
const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const head = git('rev-parse', 'HEAD');
const root = git('rev-list', '--max-parents=0', 'HEAD').split('\n')[0] ?? head;
const old = git('rev-parse', 'HEAD~40');

type Reads = Pick<typeof rust, keyof typeof blood>;
/** One read, answered as JSON so both modules compare alike. */
type Read = (mod: Reads) => Promise<string>;

const cases = {
  getCurrentBranch: async (m) => JSON.stringify(await m.getCurrentBranch(cwd)),
  listBranches: async (m) => JSON.stringify(await m.listBranches(cwd)),
  listBranchesDetailed: async (m) => JSON.stringify(await m.listBranchesDetailed(cwd)),
  getDefaultBranch: async (m) => JSON.stringify(await m.getDefaultBranch(cwd)),
  'getLog 20': async (m) => JSON.stringify(await m.getLog(cwd, 20)),
  'getLog 500': async (m) => JSON.stringify(await m.getLog(cwd, 500)),
  getCommitBody: async (m) => JSON.stringify(await m.getCommitBody(cwd, head)),
  'isAncestor HEAD~40': async (m) => JSON.stringify(await m.isAncestor(cwd, old, head)),
  'isAncestor root': async (m) => JSON.stringify(await m.isAncestor(cwd, root, head)),
  getUnpulledHashes: async (m) => JSON.stringify(await m.getUnpulledHashes(cwd)),
  'getCommitFiles HEAD': async (m) => JSON.stringify(await m.getCommitFiles(cwd, head)),
  'getCommitFiles HEAD~40': async (m) => JSON.stringify(await m.getCommitFiles(cwd, old)),
  getUncommittedStats: async (m) => JSON.stringify(await m.getUncommittedStats(cwd)),
} satisfies Record<string, Read>;

const RUNS = 31;

/** First call and median of the next ones, in ms, with the last answer. */
async function time(mod: Reads, read: Read) {
  const runs = new Float64Array(RUNS);
  let answer = '';
  for (let i = 0; i < RUNS; i++) {
    const start = performance.now();
    answer = await read(mod);
    runs[i] = performance.now() - start;
  }
  const median = runs.slice(1).sort()[(RUNS - 1) / 2];
  return { first: runs[0]?.toFixed(2), median: median?.toFixed(2), answer };
}

const rows = [];
for (const [call, read] of Object.entries(cases)) {
  const r = await time(rust, read);
  const b = await time(blood, read);
  rows.push({
    call,
    'same answer': r.answer === b.answer,
    'rust first': r.first,
    'rust median': r.median,
    'blood first': b.first,
    'blood median': b.median,
  });
}
console.table(rows);

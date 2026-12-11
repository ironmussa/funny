// fallow-ignore-file unused-file -- a scriptc build entry, run by hand (see README.md)
// Phase 2 spike: funny's real process layer (gitRead / executeSync / executeShell)
// in a native binary. `git-probe [dir]` prints the branch, status and last commit.
import { executeShell, executeSync, gitRead } from '../../packages/core/src/git/process.ts';

const cwd = process.argv[2] ?? process.cwd();
const t0 = performance.now();
const branch = executeSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd }).stdout.trim();
const [status, log] = await Promise.all([
  gitRead(['status', '--porcelain'], { cwd }),
  gitRead(['log', '-1', '--format=%h %s'], { cwd }),
]);
const shell = await executeShell('echo $((6 * 7))', { cwd });
let failed = '';
try {
  await gitRead(['rev-parse', 'no-such-ref'], { cwd });
} catch (error) {
  failed = error instanceof Error ? error.name : 'unknown';
}
process.stdout.write(
  `${JSON.stringify({
    branch,
    changed: status.stdout.split('\n').filter(Boolean).length,
    last: log.stdout.trim(),
    shell: shell.stdout.trim(),
    failed,
    ms: Math.round(performance.now() - t0),
  })}\n`,
);

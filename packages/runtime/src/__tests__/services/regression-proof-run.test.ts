/**
 * The regression proof against real git repositories (a bare `origin`, a fix
 * branch): what counts as a proof, and what is inconclusive. The tests are
 * `sh` scripts, so no test runner or dependency install is involved.
 */

import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createTempWorktree, executeSync } from '@funny/core/git';
import { commandQueues } from '@funny/core/ports';

import {
  fillCommand,
  inconclusiveBaseFailure,
  runProof,
  startProofJob,
  type ProofRequest,
} from '../../services/regression-proof.js';

// Each proof creates repositories and worktrees and runs the test on two or
// three checkouts, a few of them up to their own time limit (3 to 4 s); real
// git on a loaded Windows takes well past the suite's 5 s default.
setDefaultTimeout(120_000);

const dirs: string[] = [];

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return executeSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
  }).stdout.trim();
}

/**
 * A repository whose `main` has the bug (`lib.sh` prints 1, it should print
 * 2), pushed to a bare origin, and a `fix` branch with the fix plus `files`.
 * Returns the checkout and the fix commit.
 */
function repoWithFix(files: Record<string, string>): { path: string; headSha: string } {
  const origin = tempDir('funny-proof-origin-');
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  const path = tempDir('funny-proof-repo-');
  git(path, 'init', '-q', '-b', 'main');
  writeFileSync(join(path, 'lib.sh'), 'echo 1\n');
  git(path, 'add', '.');
  git(path, 'commit', '-q', '-m', 'bug');
  git(path, 'remote', 'add', 'origin', origin);
  git(path, 'push', '-q', 'origin', 'main');
  git(path, 'checkout', '-q', '-b', 'fix');
  writeFileSync(join(path, 'lib.sh'), 'echo 2\n');
  for (const [name, content] of Object.entries(files)) writeFileSync(join(path, name), content);
  git(path, 'add', '.');
  git(path, 'commit', '-q', '-m', 'fix');
  return { path, headSha: git(path, 'rev-parse', 'HEAD') };
}

function readPids(file: string): number[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(Number);
}

/** Whether `pid` is gone within `timeoutMs` (a killed orphan is reaped by init, not at once). */
async function becomesDead(pid: number, timeoutMs = 2_000): Promise<boolean> {
  const alive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const start = Date.now();
  while (alive() && Date.now() - start < timeoutMs) await Bun.sleep(25);
  return !alive();
}

/**
 * The background-process tests are POSIX only, as `killProcessGroup` is
 * (`@funny/core/git` process.ts): on Windows a test's background children
 * outlive the proof step. There Git Bash's `$!` is also an MSYS pid, not a
 * Windows one, so `process.kill` checked an unrelated process (or none) and
 * the tests failed at random or proved nothing.
 */
const killsProcessGroups = process.platform !== 'win32';

const ASSERTS_FIX = '[ "$(sh lib.sh)" = 2 ] || { echo "assertion failed: expected 2"; exit 1; }\n';

function prove(
  repo: { path: string; headSha: string },
  over: Partial<ProofRequest> = {},
): ReturnType<typeof runProof> {
  return runProof(
    repo.path,
    {
      headSha: repo.headSha,
      defaultBranch: 'main',
      rules: [{ globs: ['**/*.test.sh'], command: 'sh {{files}}' }],
      supportGlobs: [],
      timeoutMs: 30_000,
      ...over,
    },
    new AbortController().signal,
  );
}

describe('regression proof run', () => {
  test('a test at the repository root that fails on the base and passes on the head proves the fix', async () => {
    const result = await prove(repoWithFix({ 'lib.test.sh': ASSERTS_FIX }));
    expect(result.verdict).toBe('pass');
    expect(result.files).toEqual(['lib.test.sh']);
    expect(result.commands).toEqual(["sh 'lib.test.sh'"]);
    // The evidence kept is the base's assertion failure.
    expect(result.outputTail).toContain('assertion failed: expected 2');
  });

  test('a test of a module the pull request adds proves the fix: the base cannot load it', async () => {
    // The script stands for a runner: it reports the module it cannot load as vitest does.
    const loadsX =
      '[ -f x.sh ] || { echo "Error: Cannot find module \'./x.sh\' imported from $PWD/x.test.sh"; exit 1; }\n' +
      '[ "$(sh x.sh)" = ok ] || { echo "assertion failed"; exit 1; }\n';
    const result = await prove(repoWithFix({ 'x.sh': 'echo ok\n', 'x.test.sh': loadsX }));
    expect(result.verdict).toBe('pass');
    expect(result.files).toEqual(['x.test.sh']);
    // The evidence kept is the base's output.
    expect(result.outputTail).toContain("Cannot find module './x.sh'");
  });

  test('a test of a module nobody adds is inconclusive, and the finding names the module', async () => {
    const loadsHelpers =
      '[ "$(sh lib.sh)" = 2 ] || { echo "Error: Cannot find module \'./helpers.sh\' imported from $PWD/x.test.sh"; exit 1; }\n';
    const result = await prove(repoWithFix({ 'x.test.sh': loadsHelpers }));
    expect(result.verdict).toBe('fail');
    expect(result.failureKind).toBe('test');
    expect(result.finding).toContain('Inconclusive');
    expect(result.finding).toContain("'./helpers.sh'");
    expect(result.finding).toContain('the pull request does not add');
  });

  test('a rule command without {{files}} is refused, never run as the whole suite', async () => {
    const result = await prove(repoWithFix({ 'lib.test.sh': ASSERTS_FIX }), {
      rules: [{ globs: ['**/*.test.sh'], command: 'sh lib.test.sh ' }],
    });
    expect(result.verdict).toBe('fail');
    expect(result.finding).toContain('no {{files}} placeholder');
    expect(result.commands).toEqual([]);
  });

  test.if(killsProcessGroups)(
    'a background process a test starts does not outlive the proof step',
    async () => {
      const pidFile = join(tempDir('funny-proof-pids-'), 'pids');
      // Like the PTY daemon a runtime test starts: backgrounded, output detached.
      const leaves = `sleep 30 >/dev/null 2>&1 &\necho $! >> '${pidFile}'\n${ASSERTS_FIX}`;
      const result = await prove(repoWithFix({ 'lib.test.sh': leaves }));
      expect(result.verdict).toBe('pass');
      const pids = readPids(pidFile);
      // Head run (passes), then base run (fails), then the head again (flake check).
      expect(pids.length).toBeGreaterThanOrEqual(2);
      for (const pid of pids) expect(await becomesDead(pid)).toBe(true);
    },
  );

  test.if(killsProcessGroups)(
    'a background process a timed-out test starts dies with it',
    async () => {
      const pidFile = join(tempDir('funny-proof-pids-'), 'pids');
      const leaves = `sleep 30 >/dev/null 2>&1 &\necho $! >> '${pidFile}'\nsleep 30\n`;
      // Long enough that the test starts its background process even on a
      // loaded Windows, where Git Bash alone can take seconds to start.
      const result = await prove(repoWithFix({ 'lib.test.sh': leaves }), { timeoutMs: 10_000 });
      expect(result.verdict).toBe('fail');
      expect(result.finding).toContain('ran out of time on the head commit');
      const pids = readPids(pidFile);
      expect(pids.length).toBeGreaterThanOrEqual(1);
      for (const pid of pids) expect(await becomesDead(pid)).toBe(true);
    },
  );

  test('a test that also passes on the base does not catch the bug', async () => {
    const result = await prove(repoWithFix({ 'lib.test.sh': '[ -f lib.sh ]\n' }));
    expect(result.verdict).toBe('fail');
    expect(result.finding).toContain('pass on the base commit');
    expect(result.failureKind).toBe('test');
  });

  test('a base run that only times out is inconclusive, not a proof', async () => {
    const slowOnBase = '[ "$(sh lib.sh)" = 2 ] && exit 0\nsleep 30\n';
    // The head run must finish inside the budget and the base run use it up
    // (it sleeps 30 s): wide enough for the head on a loaded machine.
    const result = await prove(repoWithFix({ 'lib.test.sh': slowOnBase }), {
      timeoutMs: 15_000,
    });
    expect(result.verdict).toBe('fail');
    expect(result.finding).toContain('Inconclusive');
    expect(result.finding).toContain('timed out');
  });

  test('a test file that cannot load on the base is inconclusive, not a proof', async () => {
    const result = await prove(
      repoWithFix({
        'helper.sh': 'true\n',
        'lib.test.sh': '[ -f helper.sh ] || { echo "Cannot find module ./helper.sh"; exit 1; }\n',
      }),
    );
    expect(result.verdict).toBe('fail');
    expect(result.finding).toContain('could not load');
  });

  test('a test that passes on the head once and then fails is flaky', async () => {
    const counter = join(tempDir('funny-proof-counter-'), 'runs');
    const flaky = `n=$(cat '${counter}' 2>/dev/null || echo 0)\necho $((n + 1)) > '${counter}'\n[ "$n" = 0 ]\n`;
    const result = await prove(repoWithFix({ 'lib.test.sh': flaky }));
    expect(result.verdict).toBe('fail');
    expect(result.finding).toContain('flaky');
    expect(result.failureKind).toBe('test');
  });

  test('the setup command prepares both checkouts before their tests', async () => {
    const needsSetup = `[ -f .prepared ] || { echo "not prepared"; exit 1; }\n${ASSERTS_FIX}`;
    const repo = repoWithFix({ 'lib.test.sh': needsSetup });
    expect((await prove(repo)).finding).toContain('Tests fail on the head commit');
    expect((await prove(repo, { setupCommand: 'touch .prepared' })).verdict).toBe('pass');
  });

  test("without a setup command, the head's .funny.json postCreate prepares both checkouts", async () => {
    const needsSetup = `[ -f .prepared ] || { echo "not prepared"; exit 1; }\n${ASSERTS_FIX}`;
    const repo = repoWithFix({
      'lib.test.sh': needsSetup,
      '.funny.json': JSON.stringify({ postCreate: ['touch .prepared'] }),
    });
    expect((await prove(repo)).verdict).toBe('pass');
  });

  test('a postCreate entry that names its queue prepares the checkouts too', async () => {
    const needsSetup = `[ -f .prepared ] || { echo "not prepared"; exit 1; }\n${ASSERTS_FIX}`;
    const repo = repoWithFix({
      'lib.test.sh': needsSetup,
      '.funny.json': JSON.stringify({ postCreate: [{ cmd: 'touch .prepared', queue: 'install' }] }),
    });
    expect((await prove(repo)).verdict).toBe('pass');
  });

  test("the setup waits while the project's setup queue is full", async () => {
    const repo = repoWithFix({ 'lib.test.sh': ASSERTS_FIX });
    const settings = { project: repo.path, queue: 'setup', limit: 2 };
    const held = [await commandQueues.acquire(settings), await commandQueues.acquire(settings)];
    let done = false;
    const proving = prove(repo, { setupCommand: 'true' }).then((r) => {
      done = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 1_500));
    expect(done).toBe(false);
    for (const release of held) release();
    expect((await proving).verdict).toBe('pass');
  });

  test('a setup command that fails is reported, not run as a test', async () => {
    const result = await prove(repoWithFix({ 'lib.test.sh': ASSERTS_FIX }), {
      setupCommand: 'exit 3',
    });
    expect(result.verdict).toBe('fail');
    expect(result.finding).toContain('Setup failed on the head');
    expect(result.failureKind).toBe('environment');
  });

  test('a head pushed from elsewhere is fetched and proved only when the caller allows it', async () => {
    const fixed = repoWithFix({ 'lib.test.sh': ASSERTS_FIX });
    const origin = git(fixed.path, 'remote', 'get-url', 'origin');
    git(fixed.path, 'push', '-q', 'origin', 'fix');
    // GitHub serves any reachable commit by its SHA; a bare repository must be told to.
    git(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
    // A checkout that has only main: the fix commit is not here.
    const other = tempDir('funny-proof-other-');
    // --no-local: a local clone would hardlink every object, the fix commit included.
    git(other, 'clone', '-q', '--no-local', '--single-branch', '-b', 'main', origin, '.');
    expect(() => git(other, 'cat-file', '-e', fixed.headSha)).toThrow();
    expect(git(other, 'log', '--all', '--format=%H')).not.toContain(fixed.headSha);

    // Not fetched, so not run, unless the caller says this checkout may run it.
    const refused = await prove({ path: other, headSha: fixed.headSha });
    expect(refused).toMatchObject({ verdict: 'fail', failureKind: 'environment' });
    expect(refused.finding).toContain('pushed from elsewhere');
    expect(git(other, 'log', '--all', '--format=%H')).not.toContain(fixed.headSha);

    const result = await prove({ path: other, headSha: fixed.headSha }, { fetchHead: true });
    expect(result.verdict).toBe('pass');
  });

  // Openspec factory-change-kinds: a change that fixes no behavior is proved on the head alone.
  describe('on the head alone', () => {
    /** A test that counts its runs in a file outside the checkout, and fails on run `failsOn`. */
    function counted(failsOn = 0) {
      const counter = join(tempDir('funny-proof-counter-'), 'runs');
      const script = `n=$(cat '${counter}' 2>/dev/null || echo 0)\nn=$((n + 1))\necho $n > '${counter}'\necho "run $n"\n[ "$n" != ${failsOn} ]\n`;
      return { script, runs: () => Number(readFileSync(counter, 'utf8')) };
    }

    test('five passes are a pass, and the base is never run', async () => {
      const { script, runs } = counted();
      const result = await prove(repoWithFix({ 'lib.test.sh': script }), {
        mode: 'head-only',
        headRuns: 5,
      });
      // The same test passes on the base too: the strict proof refuses it.
      expect(result).toMatchObject({ verdict: 'pass', mode: 'head-only' });
      expect(runs()).toBe(5);
      expect(result.outputTail).toContain('run 5');
    });

    test('a failure on the fourth run is flaky', async () => {
      const { script, runs } = counted(4);
      const result = await prove(repoWithFix({ 'lib.test.sh': script }), {
        mode: 'head-only',
        headRuns: 5,
      });
      expect(result).toMatchObject({ verdict: 'fail', failureKind: 'test' });
      expect(result.finding).toContain('flaky');
      expect(runs()).toBe(4);
    });

    test('the strict proof answers its mode too', async () => {
      const result = await prove(repoWithFix({ 'lib.test.sh': ASSERTS_FIX }));
      expect(result.mode).toBe('regression');
    });
  });

  test('no changed test file is skipped', async () => {
    const result = await prove(repoWithFix({ 'notes.md': 'x\n' }));
    expect(result.verdict).toBe('skipped');
  });
});

describe('regression proof jobs', () => {
  test("a project's first proof removes the worktrees a killed runner left behind", async () => {
    const repo = repoWithFix({ 'lib.test.sh': ASSERTS_FIX });
    const leftover = (
      await createTempWorktree(repo.path, repo.headSha, 'leftover')
    )._unsafeUnwrap();
    expect(existsSync(leftover)).toBe(true);

    const job = startProofJob('thread-sweep', repo.path, {
      headSha: repo.headSha,
      defaultBranch: 'main',
      rules: [{ globs: ['**/*.test.sh'], command: 'sh {{files}}' }],
      supportGlobs: [],
      timeoutMs: 30_000,
    });
    while (job.state === 'running') await new Promise((resolve) => setTimeout(resolve, 20));

    expect(job.result?.verdict).toBe('pass');
    expect(existsSync(leftover)).toBe(false);
  });
});

describe('joining a running proof', () => {
  test('a proof is joined for the same commit and mode only', async () => {
    const repo = repoWithFix({ 'lib.test.sh': `sleep 1\n${ASSERTS_FIX}` });
    const request: ProofRequest = {
      headSha: repo.headSha,
      defaultBranch: 'main',
      rules: [{ globs: ['**/*.test.sh'], command: 'sh {{files}}' }],
      supportGlobs: [],
      timeoutMs: 30_000,
    };
    const strict = startProofJob('thread-modes', repo.path, request);
    expect(startProofJob('thread-modes', repo.path, request).id).toBe(strict.id);
    const headOnly = startProofJob('thread-modes', repo.path, { ...request, mode: 'head-only' });
    expect(headOnly.id).not.toBe(strict.id);
    // Two runs do not answer for five; five do for two.
    const five = startProofJob('thread-modes', repo.path, {
      ...request,
      mode: 'head-only',
      headRuns: 5,
    });
    expect(five.id).not.toBe(headOnly.id);
    const two = { ...request, mode: 'head-only' as const, headRuns: 2 };
    expect(startProofJob('thread-modes', repo.path, two).id).toBe(five.id);
    while (five.state === 'running') await Bun.sleep(20);
    expect(five.result).toMatchObject({ verdict: 'pass', mode: 'head-only' });
  });
});

describe('regression proof helpers', () => {
  test('`{{files}}` is replaced literally, every time, with each file quoted', () => {
    expect(fillCommand('bun test {{files}}', ["a$'b.test.ts", 'c$&.test.ts'])).toBe(
      "bun test 'a$'\\''b.test.ts' 'c$&.test.ts'",
    );
    expect(fillCommand('x {{files}} && y {{files}}', ['t.ts'])).toBe("x 't.ts' && y 't.ts'");
    expect(fillCommand('bun test {{files}}', ['pkg/a.test.ts'], 'pkg')).toBe(
      "bun test 'a.test.ts'",
    );
  });

  test('only an assertion failure on the base counts', () => {
    expect(
      inconclusiveBaseFailure({ kind: 'exited', exitCode: 1, output: 'expected 2' }),
    ).toBeNull();
    expect(inconclusiveBaseFailure({ kind: 'timed-out', output: '' })).toContain('timed out');
    expect(
      inconclusiveBaseFailure({
        kind: 'exited',
        exitCode: 1,
        output: 'SyntaxError: Unexpected token',
      }),
    ).toContain('could not load');
  });
});

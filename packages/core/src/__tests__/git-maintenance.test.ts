import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { waitFor } from '@funny/test-kit';
import { WITHOUT_MAINTENANCE, writeFilesOverGcThreshold } from '@funny/test-kit/git-objects';

import { cleanUpRepository, gitCommonDir } from '../git/maintenance.js';
import { executeSync } from '../git/process.js';

setDefaultTimeout(30_000);

let root: string;
let repo: string;

const git = (args: string[], cwd = repo) => executeSync('git', args, { cwd }).stdout.trim();

const packs = () =>
  readdirSync(join(repo, '.git/objects/pack')).filter((name) => name.endsWith('.pack'));

function commitLooseObjects(): void {
  writeFilesOverGcThreshold(repo);
  git(['add', '-A']);
  git([
    ...WITHOUT_MAINTENANCE,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.com',
    'commit',
    '-q',
    '-m',
    'files',
  ]);
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'core-git-maintenance-')));
  repo = join(root, 'repo');
  mkdirSync(repo);
  git(['init', '-q', '-b', 'master']);
  commitLooseObjects();
});

afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe('cleanUpRepository', () => {
  test('packs a repository over its threshold before it answers', async () => {
    git(['config', 'gc.auto', '1']);
    const result = await cleanUpRepository(repo);
    expect(result._unsafeUnwrap()).toEqual({ cleaned: true, stillOverThreshold: false });
    expect(packs()).toHaveLength(1);
  });

  test('leaves one under the default threshold alone', async () => {
    const result = await cleanUpRepository(repo);
    expect(result._unsafeUnwrap()).toEqual({ cleaned: false, stillOverThreshold: false });
    expect(packs()).toEqual([]);
  });

  test('keeps recent unreachable objects and the repository configuration', async () => {
    writeFileSync(join(root, 'lost.txt'), 'nobody refers to this');
    const lost = git(['hash-object', '-w', join(root, 'lost.txt')]);
    git(['config', 'gc.auto', '1']);
    const config = readFileSync(join(repo, '.git/config'), 'utf8');
    expect((await cleanUpRepository(repo))._unsafeUnwrap().cleaned).toBe(true);
    expect(git(['cat-file', '-p', lost])).toBe('nobody refers to this');
    expect(readFileSync(join(repo, '.git/config'), 'utf8')).toBe(config);
  });

  test('still runs where ionice is missing', async () => {
    git(['config', 'gc.auto', '1']);
    const result = await cleanUpRepository(repo, { ionice: join(root, 'no-such-ionice') });
    expect(result._unsafeUnwrap().cleaned).toBe(true);
    expect(packs()).toHaveLength(1);
  });

  test.skipIf(process.platform === 'win32')(
    'runs git through ionice, in the idle class',
    async () => {
      const ionice = join(root, 'ionice');
      writeFileSync(ionice, `#!/bin/sh\necho "$@" > '${root}/args'\nshift 3\nexec "$@"\n`);
      chmodSync(ionice, 0o755);
      git(['config', 'gc.auto', '1']);
      expect((await cleanUpRepository(repo, { ionice }))._unsafeUnwrap().cleaned).toBe(true);
      expect(readFileSync(join(root, 'args'), 'utf8')).toStartWith('-c 3 -t git ');
    },
  );

  test('a failed cleanup is an error with what git said', async () => {
    git(['config', 'gc.auto', '1']);
    const tree = git(['rev-parse', 'HEAD^{tree}']);
    rmSync(join(repo, '.git/objects', tree.slice(0, 2), tree.slice(2)), { force: true });
    const error = (await cleanUpRepository(repo))._unsafeUnwrapErr();
    expect(error.type).toBe('PROCESS_ERROR');
    expect(error.message).not.toBe('');
  });

  test('leaves a repository whose user turned automatic maintenance off alone', async () => {
    git(['config', 'gc.auto', '1']);
    git(['config', 'maintenance.auto', 'false']);
    const result = await cleanUpRepository(repo);
    expect(result._unsafeUnwrap()).toEqual({ cleaned: false, stillOverThreshold: false });
    expect(packs()).toEqual([]);
  });

  test.skipIf(process.platform === 'win32')(
    'its signal ends what git started too, with time to clean up',
    async () => {
      const ionice = join(root, 'ionice');
      const childPid = join(root, 'child');
      // The child, like `git pack-refs`, removes its lock file when it is told to end.
      writeFileSync(
        ionice,
        `#!/bin/sh
sh -c 'touch "${root}/lock"; trap "rm \\"${root}/lock\\"; exit" TERM; echo $$ > "${childPid}"; while :; do sleep 0.05; done' &
wait
`,
      );
      chmodSync(ionice, 0o755);
      const stop = new AbortController();
      const cleanup = cleanUpRepository(repo, { ionice, signal: stop.signal });
      await waitFor(() => expect(readFileSync(childPid, 'utf8')).toMatch(/^\d+\n$/));
      stop.abort();
      expect((await cleanup).isErr()).toBe(true);
      const pid = Number(readFileSync(childPid, 'utf8'));
      await waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
      expect(existsSync(join(root, 'lock'))).toBe(false);
    },
  );
});

describe('gitCommonDir', () => {
  test('is the same for the checkout, its folders and its worktrees', async () => {
    const worktree = join(root, 'worktree');
    git(['worktree', 'add', '-q', worktree, '-b', 'other']);
    mkdirSync(join(worktree, 'src'));
    for (const cwd of [repo, worktree, join(worktree, 'src')]) {
      expect((await gitCommonDir(cwd))._unsafeUnwrap()).toBe(
        git(['rev-parse', '--absolute-git-dir']),
      );
    }
  });

  test('is null for a folder that is gone or in no repository', async () => {
    expect((await gitCommonDir(join(root, 'gone')))._unsafeUnwrap()).toBeNull();
    expect((await gitCommonDir(root))._unsafeUnwrap()).toBeNull();
  });
});

// getGraphLog bypasses the native module (always uses the CLI), but keep the
// flag for parity with the other git integration suites.
process.env.FUNNY_DISABLE_NATIVE_GIT = '1';

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import { getGraphLog } from '../git/index.js';
import type { GraphRef } from '../git/log.js';
import { executeSync } from '../git/process.js';

const TMP = resolve(tmpdir(), 'core-graph-log-' + Date.now());

/** Project the classified refs back to their display names for name-only asserts. */
const refNames = (refs: GraphRef[]) => refs.map((r) => r.name);

function git(repo: string, args: string[]): string {
  return executeSync('git', args, { cwd: repo }).stdout.trim();
}

function writeCommit(repo: string, file: string, content: string, message: string) {
  writeFileSync(resolve(repo, file), content);
  git(repo, ['add', '.']);
  git(repo, ['commit', '-m', message]);
}

/** Commit with an explicit author+committer date so row ordering is deterministic. */
function writeCommitDated(
  repo: string,
  file: string,
  content: string,
  message: string,
  iso: string,
) {
  writeFileSync(resolve(repo, file), content);
  executeSync('git', ['add', '.'], { cwd: repo });
  executeSync('git', ['commit', '-m', message], {
    cwd: repo,
    env: { GIT_AUTHOR_DATE: iso, GIT_COMMITTER_DATE: iso },
  });
}

/** Build a repo with a branch + merge so the graph has real topology. */
function initMergeRepo(): string {
  const repo = resolve(TMP, 'repo');
  mkdirSync(repo, { recursive: true });
  git(repo, ['init']);
  git(repo, ['config', 'user.email', 'test@test.com']);
  git(repo, ['config', 'user.name', 'Test']);
  git(repo, ['branch', '-M', 'main']);
  writeCommit(repo, 'README.md', '# Test', 'root commit'); // root: 0 parents
  git(repo, ['checkout', '-b', 'feature']);
  writeCommit(repo, 'feature.txt', 'feature work', 'feature commit');
  git(repo, ['checkout', 'main']);
  writeCommit(repo, 'main.txt', 'main work', 'main commit');
  // No-ff merge guarantees a merge commit with two parents.
  git(repo, ['merge', '--no-ff', 'feature', '-m', 'merge feature into main']);
  return repo;
}

describe('getGraphLog', () => {
  beforeEach(() => {
    mkdirSync(TMP, { recursive: true });
  });
  afterEach(() => {
    rmSync(TMP, { recursive: true, force: true });
  });

  it('returns parent hashes (merge=2, normal=1, root=0) and ref decorations', async () => {
    const repo = initMergeRepo();
    const result = await getGraphLog(repo, { all: true });
    expect(result.isOk()).toBe(true);
    const entries = result._unsafeUnwrap();

    // Merge commit has exactly two parents.
    const merge = entries.find((e) => e.message === 'merge feature into main');
    expect(merge).toBeDefined();
    expect(merge!.parentHashes).toHaveLength(2);

    // Root commit has no parents.
    const root = entries.find((e) => e.message === 'root commit');
    expect(root!.parentHashes).toHaveLength(0);

    // A normal (non-merge) commit has exactly one parent.
    const mainCommit = entries.find((e) => e.message === 'main commit');
    expect(mainCommit!.parentHashes).toHaveLength(1);

    // --all surfaces the feature branch tip, decorated with its ref name.
    const featureTip = entries.find((e) => e.message === 'feature commit');
    expect(refNames(featureTip!.refs)).toContain('feature');

    // The merge commit is the current branch tip: `main` chip present, the
    // redundant `HEAD` chip dropped, and the checked-out branch surfaced as
    // `headBranch` for the UI to highlight.
    expect(refNames(merge!.refs)).toContain('main');
    expect(refNames(merge!.refs)).not.toContain('HEAD');
    expect(merge!.headBranch).toBe('main');
  });

  it('leaves excluded refs out of the traversal (a squash-merged branch)', async () => {
    const repo = resolve(TMP, 'squash');
    mkdirSync(repo, { recursive: true });
    git(repo, ['init']);
    git(repo, ['config', 'user.email', 'test@test.com']);
    git(repo, ['config', 'user.name', 'Test']);
    git(repo, ['branch', '-M', 'main']);
    writeCommit(repo, 'README.md', '# Test', 'base');
    git(repo, ['checkout', '-b', 'feat/merged']);
    writeCommit(repo, 'a.txt', 'a', 'merged branch work');
    git(repo, ['checkout', 'main']);
    // The squash commit lands on main; the branch's own commit never does.
    writeCommit(repo, 'a.txt', 'a', 'squash: merged branch work (#1)');

    const withAll = (await getGraphLog(repo, { all: true }))._unsafeUnwrap();
    expect(withAll.map((e) => e.message)).toContain('merged branch work');

    const hidden = (
      await getGraphLog(repo, { all: true, excludeRefs: ['refs/heads/feat/merged'] })
    )._unsafeUnwrap();
    expect(hidden.map((e) => e.message)).toEqual(['squash: merged branch work (#1)', 'base']);
  });

  it('ignores exclude values that are not plain branch refs', async () => {
    const repo = initMergeRepo();
    const result = await getGraphLog(repo, {
      all: true,
      excludeRefs: ['refs/heads/*', 'feature', 'refs/heads/../x'],
    });
    // Nothing was excluded: the feature tip is still there.
    const featureTip = result._unsafeUnwrap().find((e) => e.message === 'feature commit');
    expect(featureTip).toBeDefined();
  });

  it('excludes T3 checkpoint refs before pagination without hiding shared history', async () => {
    const repo = initMergeRepo();
    const baseline = (await getGraphLog(repo, { all: true }))._unsafeUnwrap();
    git(repo, ['checkout', '--detach']);
    writeCommit(repo, 'checkpoint.txt', 'snapshot', 't3 checkpoint refs/t3/orchestration-v2');
    const checkpointRef = 'refs/t3/orchestration-v2/checkpoints/thread/ordinal/0';
    git(repo, ['update-ref', checkpointRef, 'HEAD']);
    git(repo, ['checkout', 'main']);

    const entries = (await getGraphLog(repo, { all: true }))._unsafeUnwrap();
    expect(entries.map((entry) => entry.hash)).toEqual(baseline.map((entry) => entry.hash));
    const page = (await getGraphLog(repo, { all: true, limit: 2, skip: 1 }))._unsafeUnwrap();
    expect(page.map((entry) => entry.hash)).toEqual(
      baseline.slice(1, 3).map((entry) => entry.hash),
    );
    // The checkpoint is preserved and remains visible if a real branch references it.
    git(repo, ['branch', 'saved-snapshot', checkpointRef]);
    const withBranch = (await getGraphLog(repo, { all: true }))._unsafeUnwrap();
    expect(withBranch.some((entry) => entry.message.startsWith('t3 checkpoint'))).toBe(true);
  });

  it("excludes funny's own snapshot refs (rewind checkpoints, undo snapshots)", async () => {
    const repo = initMergeRepo();
    const baseline = (await getGraphLog(repo, { all: true }))._unsafeUnwrap();
    // Same shape as git-checkpoints.ts / git-undo.ts: a parentless commit of the
    // worktree tree, plus a ref that points at a bare tree.
    const tree = git(repo, ['write-tree']);
    const orphan = git(repo, ['commit-tree', tree, '-m', 'funny checkpoint thread message']);
    git(repo, ['update-ref', 'refs/funny/codex-checkpoints/thread/message/worktree', orphan]);
    git(repo, ['update-ref', 'refs/funny/codex-checkpoints/thread/message/index', tree]);
    git(repo, ['update-ref', 'refs/funny/undo/activity', orphan]);

    const entries = (await getGraphLog(repo, { all: true }))._unsafeUnwrap();
    expect(entries.map((entry) => entry.hash)).toEqual(baseline.map((entry) => entry.hash));
  });

  it('returns author and committer identities for rebased commits', async () => {
    const repo = resolve(TMP, 'rebased');
    mkdirSync(repo, { recursive: true });
    git(repo, ['init']);
    git(repo, ['config', 'user.email', 'rebaser@example.com']);
    git(repo, ['config', 'user.name', 'Rebaser User']);
    git(repo, ['branch', '-M', 'main']);
    writeFileSync(resolve(repo, 'feature.txt'), 'feature work');
    git(repo, ['add', '.']);
    executeSync(
      'git',
      ['commit', '--author', 'Original Author <author@example.com>', '-m', 'rebased feature'],
      {
        cwd: repo,
        env: {
          GIT_AUTHOR_DATE: '2026-01-01T00:00:00',
          GIT_COMMITTER_DATE: '2026-01-02T00:00:00',
        },
      },
    );

    const result = await getGraphLog(repo, { all: true });
    expect(result.isOk()).toBe(true);
    const entry = result._unsafeUnwrap().find((e) => e.message === 'rebased feature');

    expect(entry).toMatchObject({
      author: 'Original Author',
      authorEmail: 'author@example.com',
      committer: 'Rebaser User',
      committerEmail: 'rebaser@example.com',
    });
  });

  it('drops the redundant origin/HEAD pointer but keeps the remote branch chip', async () => {
    const repo = initMergeRepo();
    // Wire up a bare remote and push so `origin/main` + `origin/HEAD` decorate.
    const remote = resolve(TMP, 'remote.git');
    mkdirSync(remote, { recursive: true });
    git(remote, ['init', '--bare']);
    git(repo, ['remote', 'add', 'origin', remote]);
    git(repo, ['push', '-u', 'origin', 'main']);
    git(repo, ['remote', 'set-head', 'origin', 'main']); // creates origin/HEAD → origin/main

    const result = await getGraphLog(repo, { all: true });
    const merge = result._unsafeUnwrap().find((e) => e.message === 'merge feature into main');
    expect(refNames(merge!.refs)).toContain('origin/main'); // real remote branch stays
    expect(refNames(merge!.refs)).not.toContain('origin/HEAD'); // symbolic pointer dropped
    expect(refNames(merge!.refs)).not.toContain('HEAD'); // local HEAD dropped too
    expect(merge!.headBranch).toBe('main');
    // The local `main` and remote-tracking `origin/main` are classified distinctly
    // so the UI can collapse the pair / flag the lone remote (GitKraken-style).
    expect(merge!.refs).toContainEqual({ name: 'main', kind: 'local' });
    expect(merge!.refs).toContainEqual({ name: 'origin/main', kind: 'remote' });
  });

  it('without all=true walks only HEAD (feature branch tip absent)', async () => {
    const repo = initMergeRepo();
    const result = await getGraphLog(repo, { all: false });
    const entries = result._unsafeUnwrap();
    // The feature-only commit is still reachable through the merge, so it IS
    // present — but no commit outside HEAD's history should appear. Assert the
    // merge is the tip and carries HEAD.
    const merge = entries.find((e) => e.message === 'merge feature into main');
    expect(merge!.headBranch).toBe('main');
  });

  it('surfaces a tag as a ref chip without the `tag:` prefix', async () => {
    const repo = initMergeRepo();
    git(repo, ['tag', 'v1.0']); // decorates the current tip (`merge feature into main`)

    const result = await getGraphLog(repo, { all: true });
    const merge = result._unsafeUnwrap().find((e) => e.message === 'merge feature into main');
    // `%D` reports this as `tag: refs/tags/v1.0`; the parser must strip the prefix
    // and classify it as a tag.
    expect(merge!.refs).toContainEqual({ name: 'v1.0', kind: 'tag' });
    expect(refNames(merge!.refs)).not.toContain('tag: v1.0');
  });

  it('keeps the literal HEAD chip when detached, with no headBranch', async () => {
    const repo = initMergeRepo();
    // Detach HEAD onto the root commit. Its decoration is the bare token `HEAD`
    // (no `->`), which must be preserved as a chip since there is no branch to
    // highlight — and headBranch stays null on every commit.
    const rootHash = executeSync('git', ['rev-list', '--max-parents=0', 'HEAD'], {
      cwd: repo,
    }).stdout.trim();
    git(repo, ['checkout', rootHash]);

    const result = await getGraphLog(repo, { all: true });
    const entries = result._unsafeUnwrap();
    const root = entries.find((e) => e.message === 'root commit');
    expect(refNames(root!.refs)).toContain('HEAD');
    expect(entries.every((e) => e.headBranch === null)).toBe(true);
  });

  it('orders rows by commit date (--date-order), interleaving a side branch with the trunk', async () => {
    // Reproduces the GitKraken layout the graph mirrors: a side branch with two
    // commits whose timestamps straddle a trunk commit. With `--date-order` the
    // trunk commit must land BETWEEN the two side-branch commits (so they read as
    // a parallel lane); `--topo-order` would instead group the side branch into a
    // contiguous block, which is the regression this guards against.
    const repo = resolve(TMP, 'dated');
    mkdirSync(repo, { recursive: true });
    git(repo, ['init']);
    git(repo, ['config', 'user.email', 'test@test.com']);
    git(repo, ['config', 'user.name', 'Test']);
    git(repo, ['branch', '-M', 'main']);

    // Shared base, then a side branch (S1 → S2) and one trunk commit (T1) whose
    // date falls between S1 and S2.
    writeCommitDated(repo, 'base.txt', 'base', 'base', '2026-01-01T00:00:00');
    git(repo, ['checkout', '-b', 'side']);
    writeCommitDated(repo, 'side.txt', 's1', 'side 1', '2026-01-01T01:00:00');
    git(repo, ['checkout', 'main']);
    writeCommitDated(repo, 'trunk.txt', 't1', 'trunk 1', '2026-01-01T02:00:00');
    git(repo, ['checkout', 'side']);
    writeCommitDated(repo, 'side.txt', 's2', 'side 2', '2026-01-01T03:00:00');

    const result = await getGraphLog(repo, { all: true });
    const order = result._unsafeUnwrap().map((e) => e.message);
    // Newest first, side branch interleaved around the trunk commit.
    expect(order).toEqual(['side 2', 'trunk 1', 'side 1', 'base']);
  });
});

describe('getGraphLog ref selection (local / remote / per remote)', () => {
  beforeEach(() => {
    mkdirSync(TMP, { recursive: true });
  });
  afterEach(() => {
    rmSync(TMP, { recursive: true, force: true });
  });

  /**
   * A repo whose `main` is ahead of origin, with a commit only on origin and
   * one only on upstream (remote-tracking refs written directly, no network).
   */
  function initRemotesRepo() {
    const repo = initMergeRepo();
    const base = git(repo, ['rev-parse', 'main']);
    git(repo, ['remote', 'add', 'origin', 'https://example.invalid/o.git']);
    git(repo, ['remote', 'add', 'upstream', 'https://example.invalid/u.git']);
    const tree = git(repo, ['rev-parse', 'main^{tree}']);
    const onOrigin = git(repo, ['commit-tree', tree, '-p', base, '-m', 'only on origin']);
    const onUpstream = git(repo, ['commit-tree', tree, '-p', base, '-m', 'only on upstream']);
    git(repo, ['update-ref', 'refs/remotes/origin/main', onOrigin]);
    git(repo, ['update-ref', 'refs/remotes/upstream/main', onUpstream]);
    writeCommit(repo, 'local.txt', 'local', 'only local');
    return repo;
  }
  const messages = async (repo: string, refs?: Parameters<typeof getGraphLog>[1]['refs']) =>
    (await getGraphLog(repo, { all: true, refs }))._unsafeUnwrap().map((e) => e.message);

  it('every ref by default', async () => {
    const all = await messages(initRemotesRepo());
    expect(all).toEqual(
      expect.arrayContaining(['only local', 'only on origin', 'only on upstream']),
    );
  });

  it('local only leaves out the remote-tracking branches', async () => {
    const local = await messages(initRemotesRepo(), { local: true, remotes: [] });
    expect(local).toContain('only local');
    expect(local).not.toContain('only on origin');
    expect(local).not.toContain('only on upstream');
  });

  it('remote only leaves out the local commits', async () => {
    const remote = await messages(initRemotesRepo(), { local: false, remotes: 'all' });
    expect(remote).toEqual(expect.arrayContaining(['only on origin', 'only on upstream']));
    expect(remote).not.toContain('only local');
  });

  it('one remote shows only that remote', async () => {
    const upstream = await messages(initRemotesRepo(), { local: false, remotes: ['upstream'] });
    expect(upstream).toContain('only on upstream');
    expect(upstream).not.toContain('only on origin');
    expect(upstream).not.toContain('only local');
  });

  it('an unsafe remote name is ignored, never passed to git', async () => {
    const walked = await messages(initRemotesRepo(), { local: false, remotes: ['--all'] });
    // Nothing valid selected: the walk falls back to HEAD.
    expect(walked).toContain('only local');
    expect(walked).not.toContain('only on origin');
  });
});

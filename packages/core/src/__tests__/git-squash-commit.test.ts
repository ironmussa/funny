process.env.FUNNY_DISABLE_NATIVE_GIT = '1';

import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import { getGraphLog } from '../git/index.js';
import { executeSync } from '../git/process.js';
import { detectSquashCommit } from '../git/squash-commit.js';

const GITHUB = 'noreply@github.com';

const squashBody = [
  '* chore(spike): add phase 0 relay spike',
  '',
  '* docs(openspec): propose the change',
  '  continued on a second line',
  '',
  '* feat(desktop): scaffold Electron shell',
  '',
  '---------',
  '',
  'Co-authored-by: Someone <someone@example.com>',
].join('\n');

describe('detectSquashCommit', () => {
  it('reads the pull request, title and squashed commits of a GitHub squash merge', () => {
    expect(
      detectSquashCommit({
        message: 'feat(desktop): migrate to Electron (#574)',
        body: squashBody,
        committerEmail: GITHUB,
        parentHashes: ['a'],
      }),
    ).toEqual({
      pullRequest: 574,
      title: 'feat(desktop): migrate to Electron',
      commits: [
        'chore(spike): add phase 0 relay spike',
        'docs(openspec): propose the change',
        'feat(desktop): scaffold Electron shell',
      ],
    });
  });

  it('marks a one-commit pull request, which GitHub squashes without a list', () => {
    expect(
      detectSquashCommit({
        message: 'fix(server): run the backfill in the transaction (#575)',
        body: 'The backfill ran outside the migration.',
        committerEmail: GITHUB,
        parentHashes: ['a'],
      }),
    ).toEqual({
      pullRequest: 575,
      title: 'fix(server): run the backfill in the transaction',
      commits: [],
    });
  });

  it('does not count a one-commit message bullet list as squashed commits', () => {
    expect(
      detectSquashCommit({
        message: 'fix: validate input (#12)',
        body: 'Validate the form.\n\n* reject empty input\n* preserve whitespace',
        committerEmail: GITHUB,
        parentHashes: ['a'],
      }),
    ).toEqual({ pullRequest: 12, title: 'fix: validate input', commits: [] });
  });

  it('does not count a single bullet as a list of squashed commits', () => {
    expect(
      detectSquashCommit({
        message: 'fix: one thing (#13)',
        body: '* the only point',
        committerEmail: GITHUB,
        parentHashes: ['a'],
      })?.commits,
    ).toEqual([]);
  });

  it('ignores a `(#N)` subject committed by someone other than GitHub', () => {
    expect(
      detectSquashCommit({
        message: 'fix: follow-up to (#12)',
        body: squashBody,
        committerEmail: 'dev@example.com',
        parentHashes: ['a'],
      }),
    ).toBeNull();
  });

  it('ignores a GitHub commit without a pull request suffix (rebase and merge)', () => {
    expect(
      detectSquashCommit({
        message: 'fix: something',
        body: '',
        committerEmail: GITHUB,
        parentHashes: ['a'],
      }),
    ).toBeNull();
  });

  it('ignores a merge commit, which its two parents already mark', () => {
    expect(
      detectSquashCommit({
        message: 'Merge branch x (#9)',
        body: '',
        committerEmail: GITHUB,
        parentHashes: ['a', 'b'],
      }),
    ).toBeNull();
  });

  it('matches the GitHub committer email case-insensitively', () => {
    expect(
      detectSquashCommit({
        message: 'chore: tidy (#1)',
        body: '',
        committerEmail: 'NoReply@GitHub.com',
        parentHashes: ['a'],
      })?.pullRequest,
    ).toBe(1);
  });
});

describe('getGraphLog squash marker', () => {
  const TMP = resolve(tmpdir(), 'core-squash-log-' + Date.now());
  afterEach(() => rmSync(TMP, { recursive: true, force: true }));

  function commit(repo: string, file: string, message: string, committerEmail: string) {
    writeFileSync(resolve(repo, file), file);
    executeSync('git', ['add', '.'], { cwd: repo });
    executeSync('git', ['commit', '-m', message], {
      cwd: repo,
      env: {
        GIT_COMMITTER_NAME: committerEmail === GITHUB ? 'GitHub' : 'Test',
        GIT_COMMITTER_EMAIL: committerEmail,
      },
    });
  }

  it('sets `squash` only on the commit GitHub squash-merged', async () => {
    const repo = resolve(TMP, 'repo');
    mkdirSync(repo, { recursive: true });
    executeSync('git', ['init', '-b', 'main'], { cwd: repo });
    executeSync('git', ['config', 'user.email', 'test@test.com'], { cwd: repo });
    executeSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
    commit(repo, 'a.txt', 'root', 'test@test.com');
    commit(repo, 'b.txt', `feat: add b (#7)\n\n${squashBody}`, GITHUB);
    commit(repo, 'c.txt', 'fix: mention (#8) by hand', 'test@test.com');

    const entries = (await getGraphLog(repo))._unsafeUnwrap();
    const bySubject = new Map(entries.map((e) => [e.message, e]));
    expect(bySubject.get('feat: add b (#7)')?.squash).toEqual({
      pullRequest: 7,
      title: 'feat: add b',
      commits: [
        'chore(spike): add phase 0 relay spike',
        'docs(openspec): propose the change',
        'feat(desktop): scaffold Electron shell',
      ],
    });
    expect(bySubject.get('fix: mention (#8) by hand')?.squash).toBeUndefined();
    expect(bySubject.get('root')?.squash).toBeUndefined();
  });
});

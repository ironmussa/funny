process.env.FUNNY_DISABLE_NATIVE_GIT = '1';

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import { getGraphAuthors } from '../git/index.js';
import { executeSync } from '../git/process.js';

const TMP = resolve(tmpdir(), 'core-graph-authors-' + Date.now());
const repo = resolve(TMP, 'repo');

function git(args: string[], env?: Record<string, string>) {
  return executeSync('git', args, { cwd: repo, env }).stdout.trim();
}

function commitAs(name: string, email: string, file: string) {
  writeFileSync(resolve(repo, file), file);
  git(['add', '.']);
  git(['commit', '-m', file], {
    GIT_AUTHOR_NAME: name,
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: name,
    GIT_COMMITTER_EMAIL: email,
  });
}

beforeAll(() => {
  mkdirSync(repo, { recursive: true });
  git(['init']);
  git(['config', 'user.email', 'test@test.com']);
  git(['config', 'user.name', 'Test']);
  git(['branch', '-M', 'main']);
  commitAs('Alice', 'alice@example.com', 'a1');
  commitAs('Alice', 'ALICE@example.com', 'a2');
  commitAs('Bob', 'bob@example.com', 'b1');
  git(['checkout', '-b', 'feature']);
  commitAs('Carol', 'carol@example.com', 'c1');
  git(['checkout', 'main']);
});

afterAll(() => rmSync(TMP, { recursive: true, force: true }));

describe('getGraphAuthors', () => {
  it('lists every author of HEAD in one pass, most commits first, by email (newest spelling)', async () => {
    const authors = (await getGraphAuthors(repo))._unsafeUnwrap();
    expect(authors).toEqual([
      { name: 'Alice', email: 'ALICE@example.com', commits: 2 },
      { name: 'Bob', email: 'bob@example.com', commits: 1 },
    ]);
  });

  it('walks every branch with `all`', async () => {
    const authors = (await getGraphAuthors(repo, { all: true }))._unsafeUnwrap();
    expect(authors.map((a) => a.name).sort()).toEqual(['Alice', 'Bob', 'Carol']);
  });

  it('leaves out excluded refs', async () => {
    const authors = (
      await getGraphAuthors(repo, { all: true, excludeRefs: ['refs/heads/feature'] })
    )._unsafeUnwrap();
    expect(authors.map((a) => a.name)).not.toContain('Carol');
  });

  it('refuses an unsafe revision', async () => {
    expect((await getGraphAuthors(repo, { revisions: ['--output=/tmp/x'] })).isErr()).toBe(true);
  });

  it('answers no authors for a repository without commits', async () => {
    const empty = resolve(TMP, 'empty');
    mkdirSync(empty, { recursive: true });
    executeSync('git', ['init'], { cwd: empty });
    expect((await getGraphAuthors(empty))._unsafeUnwrap()).toEqual([]);
  });
});

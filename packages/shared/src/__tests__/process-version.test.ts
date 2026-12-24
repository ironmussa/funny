import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { checkoutVersion, processVersion } from '../lib/process-version';

describe('checkoutVersion', () => {
  let repo: string;
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: repo,
      encoding: 'utf8',
    }).trim();

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), 'funny-version-'));
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '--no-verify', '-m', 'first');
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  test('is the short commit, marked while there are uncommitted changes', () => {
    const commit = git('rev-parse', 'HEAD').slice(0, 8);
    expect(checkoutVersion(repo)).toBe(commit);

    writeFileSync(join(repo, 'edited.txt'), 'x');
    expect(checkoutVersion(repo)).toBe(`${commit}-dirty`);
  });

  test('is `dev` where there is no checkout', () => {
    expect(checkoutVersion(join(repo, 'missing'))).toBe('dev');
  });
});

test('a process that exports nothing does not ask git', () => {
  expect(processVersion()).toBe('dev');
});

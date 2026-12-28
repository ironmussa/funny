import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { downloadArtifacts, isTrusted, readEach, repoNodes, repoPages } from '../lib/github-read';

const folder = mkdtempSync(join(tmpdir(), 'github-read-'));
const { PATH } = process.env;
beforeAll(() => {
  process.env.PATH = `${folder}:${PATH}`;
});
afterAll(() => {
  process.env.PATH = PATH;
  rmSync(folder, { recursive: true, force: true });
});

/** Puts a gh first in the path that prints this and exits like this. */
function answer(stdout: string, status = 0, stderr = '') {
  writeFileSync(join(folder, 'stdout'), stdout);
  writeFileSync(join(folder, 'stderr'), stderr);
  const script = `#!/bin/sh\ncat '${folder}/stdout'\ncat '${folder}/stderr' >&2\nexit ${status}\n`;
  writeFileSync(join(folder, 'gh'), script, { mode: 0o755 });
}

test('a refused request is an error, never an empty list', async () => {
  answer('', 4, 'gh: To use GitHub CLI, please run gh auth login');
  await expect(repoPages('actions/runs')).rejects.toThrow('gh api exited 4: gh: To use GitHub CLI');
});

test('a run without artifacts downloads none; any other failure is an error', async () => {
  answer('', 1, 'no artifact matches any of the names or patterns provided');
  await downloadArtifacts(1, 'report-*', folder);
  answer('', 1, 'no valid artifacts found to download');
  await downloadArtifacts(1, 'report-*', folder);
  answer('', 1, 'HTTP 502');
  await expect(downloadArtifacts(1, 'report-*', folder)).rejects.toThrow('HTTP 502');
});

test('every page of a GraphQL list', async () => {
  const page = (nodes: number[]) => ({ data: { repository: { list: { nodes } } } });
  answer(JSON.stringify([page([1, 2]), page([3])]));
  expect(await repoNodes<number>('list: issues { nodes }')).toEqual([1, 2, 3]);
});

test('the answers keep the order of the items, whichever ends first', async () => {
  const items = Array.from({ length: 30 }, (_, at) => at);
  const read = (item: number) => Bun.sleep(item % 3).then(() => item * 2);
  expect(await readEach(items, read)).toEqual(items.map((item) => item * 2));
});

test('who is trusted: write access, or an app', () => {
  const by = (authorAssociation: string, type: string) =>
    isTrusted({ authorAssociation, author: { type: type } });
  expect([by('MEMBER', 'User'), by('NONE', 'Bot')]).toEqual([true, true]);
  expect([by('CONTRIBUTOR', 'User'), by('NONE', 'User')]).toEqual([false, false]);
  expect(isTrusted({ authorAssociation: 'NONE', author: null })).toBe(false);
});

import { expect, test } from 'bun:test';

import { type Commit, parseLog } from '../lib/git-history';
import { deployedCommitIn, scriptsIn, undeployedFinding } from '../undeployed-work';

const DAY_MS = 86_400_000;
const NOW = Date.UTC(2026, 11, 26);
const commit = (sha: string, daysAgo: number, subject: string, file: string): Commit => ({
  ...{ sha, subject, body: '', at: NOW - daysAgo * DAY_MS, files: [file] },
});
const SERVER = 'packages/server/src/app.ts';
const finding = (...commits: Commit[]) => {
  const line = undeployedFinding('521cc36d', commits, [], NOW);
  return line && JSON.parse(line);
};

test('reads the commit from a built script, in either form', () => {
  expect(deployedCommitIn('a={version:`0.1.14`,commit:`521cc36d`,build:0}')).toBe('521cc36d');
  expect(deployedCommitIn('version:"0.1.14",commit:"521cc36d"')).toBe('521cc36d');
  expect(deployedCommitIn('version:`0.1.14`,commit:`unknown`')).toBeUndefined();
});

test('follows the scripts of the page and the ones they load, each once', () => {
  const text =
    '<script src="/assets/index-a1.js"></script> import("./boot-b2.js") "assets/index-a1.js"';
  expect(scriptsIn(text)).toEqual(['/assets/index-a1.js', '/assets/boot-b2.js']);
});

test('work waits when its oldest commit does, and only code that is deployed counts', () => {
  expect(finding()).toBeUndefined();
  expect(finding(commit('a', 1.9, 'feat: x', SERVER))).toBeUndefined();
  expect(
    finding(
      commit('a', 9, 'docs: x', 'packages/server/README.md'),
      commit('b', 9, 'test: x', 'packages/server/src/__tests__/a.test.ts'),
      commit('c', 9, 'chore: x', 'scripts/a.ts'),
    ),
  ).toBeUndefined();
});

test('the most urgent first, and what each process would get', () => {
  expect(
    finding(
      commit('a', 1, 'feat(server): a', SERVER),
      commit('b', 1, 'fix(client): b', 'packages/client/src/App.tsx'),
      commit('c', 2, 'fix(runtime): c', 'packages/runtime/src/index.ts'),
      commit('d', 1, 'fix: a security hole', 'packages/shared/src/types.ts'),
    ),
  ).toMatchObject({
    id: 'undeployed:521cc36d',
    ...{ waitingSince: '2026-12-24', commits: 4, fixes: 3 },
    ...{ commitsForTheServer: 3, commitsForTheRunner: 2 },
    subjects: [
      'd fix: a security hole',
      'c fix(runtime): c',
      'b fix(client): b',
      'a feat(server): a',
    ],
  });
});

test('a long list is cut to what the agent gets', () => {
  const many = Array.from({ length: 300 }, (_, at) =>
    commit(`c${at}`, 3, `fix: ${'x'.repeat(200)}`, SERVER),
  );
  expect(JSON.stringify(finding(...many)).length).toBeLessThan(3_500);
});

test('a log with the body and the files of each commit', () => {
  const log =
    '\u001eab12\u001f1000\u001ffix: a\u001fone\n\ntwo\n\u001f\n\na.ts\nb.ts\n\u001ecd34\u001f2000\u001fb\u001f\u001f\n';
  expect(parseLog(log)).toEqual([
    {
      sha: 'ab12',
      at: 1_000_000,
      subject: 'fix: a',
      body: 'one\n\ntwo\n',
      files: ['a.ts', 'b.ts'],
    },
    { sha: 'cd34', at: 2_000_000, subject: 'b', body: '', files: [] },
  ]);
});

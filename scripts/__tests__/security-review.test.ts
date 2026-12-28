import { describe, expect, test } from 'bun:test';

import { areaOf, reviewFindings, weekOf } from '../security-review';

const at = (day: string) => Date.parse(`${day}T12:00:00Z`);
const commit = (sha: string, day: string, files: string[]) => ({
  ...{ sha, subject: `change ${sha}`, body: '', files },
  at: at(day),
});

test('a week starts on Monday at 00:00 UTC', () => {
  for (const day of ['2026-12-21', '2026-12-24', '2026-12-27']) {
    expect(new Date(weekOf(at(day))).toISOString()).toBe('2026-12-21T00:00:00.000Z');
  }
  expect(new Date(weekOf(at('2026-12-28'))).toISOString()).toBe('2026-12-28T00:00:00.000Z');
});

describe('the area of a commit', () => {
  test.each([
    ['packages/server/src/middleware/project-access.ts', 'accounts-and-access'],
    ['packages/server/src/services/runner-access/runner-for.ts', 'runner-isolation'],
    ['packages/server/src/services/project-secrets.ts', 'secrets-and-tokens'],
    ['packages/core/src/agents/claude-tool-gate.ts', 'agent-limits'],
    ['packages/server/src/public-api/router.ts', 'public-doors'],
    ['packages/core/src/git/checkout-path.ts', 'commands-and-files'],
    ['bun.lock', 'build-and-dependencies'],
  ])('%s', (file, area) => {
    expect(areaOf(['README.md', file])).toBe(area);
  });

  test.each([
    'packages/client/src/components/Sidebar.tsx',
    'packages/server/src/__tests__/middleware/auth.test.ts',
    'openspec/changes/project-secrets/design.md',
  ])('none: %s', (file) => {
    expect(areaOf([file])).toBeUndefined();
  });
});

test('one finding per ended week and area; this week waits', () => {
  const lock = ['bun.lock'];
  const commits = [
    commit('now', '2026-12-28', lock),
    commit('b', '2026-12-24', lock),
    commit('a', '2026-12-21', [...lock, 'packages/server/src/lib/auth.ts']),
    commit('old', '2026-12-15', lock),
    commit('older', '2026-12-10', lock),
  ];
  const found = reviewFindings(commits, at('2026-12-28')).map((line) => JSON.parse(line));
  expect(found).toEqual([
    {
      id: expect.stringMatching(/^security-review:2026-12-21:accounts-and-access:\w+$/),
      ...{ count: 1, notListed: 0, commits: ['a change a'] },
    },
    {
      id: expect.stringMatching(/^security-review:2026-12-21:build-and-dependencies:\w+$/),
      ...{ count: 1, notListed: 0, commits: ['b change b'] },
    },
    {
      id: expect.stringMatching(/^security-review:2026-12-14:build-and-dependencies:\w+$/),
      ...{ count: 1, notListed: 0, commits: ['old change old'] },
    },
  ]);
});

test('a commit that arrives after its week ended makes it another finding', () => {
  const idsOf = (...shas: string[]) =>
    reviewFindings(
      shas.map((sha) => commit(sha, '2026-12-22', ['bun.lock'])),
      at('2026-12-28'),
    ).map((line) => JSON.parse(line).id);
  expect(idsOf('a', 'b')).toEqual(idsOf('b', 'a'));
  expect(idsOf('a', 'b', 'late')).not.toEqual(idsOf('a', 'b'));
});

test('a finding fits in what funny keeps, and says how many it left out', () => {
  const many = Array.from({ length: 80 }, (_, n) => ({
    ...commit(`sha${n}`, '2026-12-22', ['bun.lock']),
    subject: '"\\'.repeat(100),
  }));
  const [line = ''] = reviewFindings(many, at('2026-12-28'));
  const { commits, count, notListed } = JSON.parse(line);
  expect(line.length).toBeLessThan(3_500);
  expect(commits.length + notListed).toBe(count);
  expect(notListed).toBeGreaterThan(0);
});

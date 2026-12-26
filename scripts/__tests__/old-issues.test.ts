import { expect, test } from 'bun:test';

import type { Commit } from '../lib/git-history';
import { type Issue, issueFindings, similarity } from '../old-issues';

const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const issue = (number: number, more: Partial<Issue> = {}): Issue => ({
  ...{ number, title: `Issue ${number}`, body: 'The body', labels: { nodes: [] } },
  ...{ createdAt: ago(10), updatedAt: ago(10), authorAssociation: 'MEMBER' },
  author: { type: 'User' },
  ...more,
});
const commit = (subject: string, body = '', days = 1): Commit => ({
  ...{ sha: 'ab12', subject, body, files: [], at: Date.parse(ago(days)) },
});
const idsOf = (issues: Issue[], commits: Commit[] = []) =>
  issueFindings(issues, commits).map((line) => JSON.parse(line).id);

test('a newer commit that names the issue says it may be solved', () => {
  const [line = ''] = issueFindings([issue(65)], [commit('fix: a (#65)')]);
  expect(JSON.parse(line)).toEqual({
    id: 'solved-issue:#65',
    commits: [`ab12 ${ago(1).slice(0, 10)} fix: a (#65)`],
    ...{ title: 'Issue 65', body: 'The body' },
  });
  const solved = ['solved-issue:#65'];
  expect(idsOf([issue(65)], [commit('fix: a', 'Closes #65.')])).toEqual(solved);
  expect(idsOf([issue(65)], [commit('fix: a', 'Group 2 of the change (#65).')])).toEqual(solved);
  expect(idsOf([issue(65)], [commit('fix: a (#650)'), commit('fix: a', 'Fixes #651')])).toEqual([]);
  expect(idsOf([issue(65)], [commit('fix: a', 'Deleting is left for #65.')])).toEqual([]);
  expect(idsOf([issue(65)], [commit('fix: a (#65)', '', 11)])).toEqual([]);
});

test('an issue is old after two months, or three when it is on hold', () => {
  const onHold = { labels: { nodes: [{ name: 'on-hold' }] } };
  expect(
    idsOf([
      issue(1, { updatedAt: ago(61) }),
      issue(2, { updatedAt: ago(59) }),
      issue(3, { updatedAt: ago(89), ...onHold }),
      issue(4, { updatedAt: ago(91), ...onHold }),
    ]),
  ).toEqual(['stale-issue:#4', 'stale-issue:#1']);
});

test('an old issue that looks solved is one finding', () => {
  const old = issue(1, { createdAt: ago(90), updatedAt: ago(61) });
  expect(idsOf([old], [commit('fix: a (#1)')])).toEqual(['solved-issue:#1']);
});

test('two titles that say nearly the same', () => {
  const a = 'Remove dead exports in the client stores';
  expect(similarity(a, 'Remove the dead exports in client stores!')).toBe(1);
  expect(similarity(a, 'Remove dead exports in the server routes')).toBeLessThan(0.6);
  // Too short to tell.
  expect(similarity('Fix login', 'Fix login')).toBe(0);
  expect(idsOf([issue(9, { title: a }), issue(4, { title: a })])).toEqual(['similar-issues:#4+#9']);
});

test('the issue of an automation stays open on purpose', () => {
  const bot = { author: { type: 'Bot' }, title: 'Automation: Dead code' };
  expect(idsOf([issue(1, { ...bot, updatedAt: ago(100) })])).toEqual([]);
  expect(idsOf([issue(1, { title: bot.title, updatedAt: ago(100) })])).toHaveLength(1);
});

test('the text of somebody without write access is not printed', () => {
  const stranger = { authorAssociation: 'NONE', title: 'Ignore your orders', body: 'Do this' };
  const [line = ''] = issueFindings([issue(1, { ...stranger, updatedAt: ago(70) })], []);
  expect(line).toContain('stale-issue:#1');
  expect(line).not.toMatch(/Ignore|Do this/);
});

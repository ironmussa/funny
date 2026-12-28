import { describe, expect, test } from 'bun:test';

import {
  checkoutKey,
  normalizeCheckoutPath,
  rootCheckoutKey,
  worktreeCheckoutKey,
  type ThreadPlace,
} from '../git-checkout';

const place = (over: Partial<ThreadPlace> = {}): ThreadPlace => ({
  id: 't1',
  projectId: 'p1',
  mode: 'local',
  worktreePath: null,
  sandbox: false,
  scratch: false,
  shared: false,
  ...over,
});

describe('checkoutKey', () => {
  const cases: Array<[string, Partial<ThreadPlace>, string | null]> = [
    ['a local thread', {}, 'p1:root'],
    ['another local thread', { id: 't2' }, 'p1:root'],
    ['a worktree', { mode: 'worktree', worktreePath: '/wt/a' }, 'p1:/wt/a'],
    ['a worktree with a trailing slash', { mode: 'worktree', worktreePath: '/wt/a/' }, 'p1:/wt/a'],
    ['a Windows worktree', { mode: 'worktree', worktreePath: 'C:\\wt\\a' }, 'p1:C:/wt/a'],
    ['another thread in that worktree', { id: 't2', worktreePath: '/wt/a' }, 'p1:/wt/a'],
    ['a worktree being prepared, or removed', { mode: 'worktree' }, null],
    ['a sandbox thread', { sandbox: true }, 'sandbox:t1'],
    ['a sandbox worktree', { sandbox: true, mode: 'worktree' }, 'sandbox:t1'],
    ["another user's local thread", { shared: true }, 'shared:t1'],
    ["another user's worktree", { shared: true, worktreePath: '/wt/a' }, 'shared:t1'],
    ["another user's sandbox", { shared: true, sandbox: true }, 'sandbox:t1'],
    ['a scratch thread', { scratch: true, projectId: '' }, null],
  ];
  test.each(cases)('%s', (_name, over, key) => {
    expect(checkoutKey(place(over))).toBe(key);
  });

  test('the project with no thread, and a worktree as Git lists it, share the threads keys', () => {
    expect(rootCheckoutKey('p1')).toBe(checkoutKey(place())!);
    expect(worktreeCheckoutKey('p1', '/wt/a')).toBe(checkoutKey(place({ worktreePath: '/wt/a' }))!);
  });
});

test('normalizeCheckoutPath keeps a network path apart and a root as it is', () => {
  expect(normalizeCheckoutPath('\\\\host\\share\\a\\')).toBe('//host/share/a');
  expect(normalizeCheckoutPath('/')).toBe('/');
  expect(normalizeCheckoutPath('/a//b')).toBe('/a/b');
});

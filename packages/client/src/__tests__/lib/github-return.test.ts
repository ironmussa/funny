import { describe, expect, test, vi } from 'bun:test';

import { takeGithubReturn } from '@/lib/github-return';

const take = (pathname: string, search = '') => {
  const history = { replaceState: vi.fn() };
  return { back: takeGithubReturn({ pathname, search }, history), history };
};

describe('takeGithubReturn', () => {
  test('takes the code out of the address bar and the history', () => {
    const { back, history } = take('/github/callback', '?code=c0de&state=s1');
    expect(back).toMatchObject({ code: 'c0de', state: 's1' });
    expect(history.replaceState).toHaveBeenCalledWith(null, '', '/github/callback');
  });

  test('an installation started on GitHub has no state', () => {
    const { back } = take('/github/callback', '?code=x&installation_id=9&setup_action=install');
    expect(back).toEqual({
      code: 'x',
      setupAction: 'install',
      state: undefined,
      error: undefined,
    });
  });

  test('any other page keeps its address', () => {
    const { back, history } = take('/acme/github/callback', '?code=x');
    expect(back).toBeNull();
    expect(history.replaceState).not.toHaveBeenCalled();
  });
});

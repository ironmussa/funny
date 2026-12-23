import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { render, screen, waitFor } from '@testing-library/react';
import { errAsync, okAsync } from 'neverthrow';
import { StrictMode } from 'react';

import '@/i18n/config';

const mocks = { complete: vi.fn(), leaveTo: vi.fn() };
mock.module('@/lib/api/github-connection', () => ({
  githubConnectionApi: { completeGithubConnection: mocks.complete },
}));
mock.module('@/components/github-connect/leave-to', () => ({ leaveTo: mocks.leaveTo }));

import { GithubCallbackPage } from '@/components/github-connect/GithubCallbackPage';

describe('GithubCallbackPage', () => {
  beforeEach(() => vi.clearAllMocks());

  test('completes the return once and goes back to where the trip began', async () => {
    mocks.complete.mockReturnValue(okAsync({ next: 'done', returnTo: '/projects/p1/threads/t1' }));
    render(
      <StrictMode>
        <GithubCallbackPage back={{ code: 'c0de', state: 's1' }} />
      </StrictMode>,
    );
    await waitFor(() => expect(mocks.leaveTo).toHaveBeenCalledWith('/projects/p1/threads/t1'));
    expect(mocks.complete).toHaveBeenCalledTimes(1);
    expect(mocks.complete.mock.calls[0]?.[0]).toMatchObject({ code: 'c0de', state: 's1' });
  });

  test('after an installation without a state, goes on to the authorization', async () => {
    const url = 'https://github.com/login/oauth/authorize?client_id=x';
    mocks.complete.mockReturnValue(okAsync({ next: 'github', url }));
    render(<GithubCallbackPage back={{ code: 'x', setupAction: 'install' }} />);
    await waitFor(() => expect(mocks.leaveTo).toHaveBeenCalledWith(url));
  });

  test('a refused return says why and stays', async () => {
    mocks.complete.mockReturnValue(
      errAsync({ type: 'BAD_REQUEST', message: 'This return belongs to another user' }),
    );
    render(<GithubCallbackPage back={{ code: 'c', state: 's' }} />);
    expect(await screen.findByTestId('github-callback-failed')).toHaveTextContent('another user');
    expect(mocks.leaveTo).not.toHaveBeenCalled();
  });

  test('an App GitHub did not create, or nothing at all, asks the server nothing', () => {
    const { rerender } = render(<GithubCallbackPage back={{ error: 'app_not_created' }} />);
    expect(screen.getByTestId('github-callback-failed')).toHaveTextContent('did not create');
    rerender(<GithubCallbackPage back={{}} />);
    expect(screen.getByTestId('github-callback-failed')).toHaveTextContent('nothing to finish');
    expect(mocks.complete).not.toHaveBeenCalled();
  });
});

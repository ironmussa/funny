import { describe, expect, test, vi } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';

import { PRRowMenu } from '@/components/pull-requests/PRRowMenu';

import { renderWithProviders } from '../helpers/render';

describe('PRRowMenu', () => {
  test('starts a thread on the head branch and opens the PR on GitHub from the ⋮ menu', async () => {
    const onCreateThread = vi.fn();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    renderWithProviders(
      <PRRowMenu
        prNumber={7}
        url="https://github.com/o/r/pull/7"
        branch="feat/x"
        onCreateThread={onCreateThread}
      />,
    );

    fireEvent.click(screen.getByTestId('pr-menu-7'));
    fireEvent.click(await screen.findByTestId('pr-create-thread-7'));
    expect(onCreateThread).toHaveBeenCalledWith('feat/x');

    fireEvent.click(screen.getByTestId('pr-menu-7'));
    fireEvent.click(await screen.findByTestId('pr-open-github-7'));
    expect(open).toHaveBeenCalledWith(
      'https://github.com/o/r/pull/7',
      '_blank',
      'noopener,noreferrer',
    );
    open.mockRestore();
  });

  test('leaves out "New thread" when the pull request has no branch', async () => {
    renderWithProviders(
      <PRRowMenu
        prNumber={7}
        url="https://github.com/o/r/pull/7"
        branch={null}
        onCreateThread={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('pr-menu-7'));
    expect(await screen.findByTestId('pr-open-github-7')).toBeInTheDocument();
    expect(screen.queryByTestId('pr-create-thread-7')).not.toBeInTheDocument();
  });
});

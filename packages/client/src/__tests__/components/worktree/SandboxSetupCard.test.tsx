import { beforeEach, describe, expect, mock, test } from 'bun:test';

import { screen, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import { renderWithProviders } from '../../helpers/render';

mock.module('@/lib/api', () => ({
  api: { getThreadSandbox: () => okAsync({ state: 'installing', error: null }) },
}));

const { WorktreeCreatedEventCard, withLiveWorktreeCard } =
  await import('@/components/worktree/WorktreeCreatedCard');
const { buildThread, seedProjectThreads } = await import('@/data/threads/testing');

const [live] = withLiveWorktreeCard([], 't1', 'setting_up')!;

function seed(runtime: 'local' | 'sandbox') {
  seedProjectThreads({
    p1: [buildThread({ id: 't1', projectId: 'p1', status: 'setting_up', runtime })],
  });
}

describe('the live setup card', () => {
  beforeEach(() => seedProjectThreads({}));

  test('a sandbox thread shows its sandbox being prepared, never a worktree', async () => {
    seed('sandbox');
    renderWithProviders(<WorktreeCreatedEventCard event={live} />);
    expect(screen.queryByTestId('worktree-created-card')).toBeNull();
    expect(screen.getByTestId('sandbox-setup-card')).toBeTruthy();
    await waitFor(() => expect(screen.getByText('Installing runner')).toBeTruthy());
  });

  test('a worktree thread keeps its card', () => {
    seed('local');
    renderWithProviders(<WorktreeCreatedEventCard event={live} />);
    expect(screen.getByTestId('worktree-created-card')).toBeTruthy();
  });
});

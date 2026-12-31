import { expect, test } from 'bun:test';

import type { PRCommit } from '@funny/shared';
import { fireEvent, screen } from '@testing-library/react';

import { PRCommitSelect } from '@/components/pull-requests/PRCommitSelect';

import { renderWithProviders } from '../helpers/render';

const commit = (sha: string, date: string, extra: Partial<PRCommit> = {}): PRCommit => ({
  sha: sha.repeat(40),
  message: `commit ${sha}`,
  author: { login: 'luis11011', avatar_url: '' },
  date,
  ...extra,
});

test('commits are grouped by day, with every author and their checks', async () => {
  renderWithProviders(
    <PRCommitSelect
      value="all"
      onValueChange={() => {}}
      commits={[
        commit('a', '2026-12-23T12:00:00Z', {
          authors: [
            { name: 'luis11011', avatar_url: '' },
            { name: 'claude', avatar_url: '' },
          ],
          checks: { state: 'passed', passed: 7, total: 9 },
        }),
        commit('b', '2026-12-23T12:05:00Z'),
        commit('c', '2026-12-29T12:00:00Z', { checks: null }),
      ]}
    />,
  );
  fireEvent.click(screen.getByTestId('pr-detail-commit-select'));

  const first = await screen.findByTestId('pr-detail-commit-aaaaaaa');
  expect(first).toHaveTextContent('luis11011');
  expect(first).toHaveTextContent('claude');
  expect(first).toHaveTextContent('7/9');
  // Without the full list, the author GitHub linked; without checks, no count.
  const last = screen.getByTestId('pr-detail-commit-ccccccc');
  expect(last).toHaveTextContent('luis11011');
  expect(screen.queryByTestId('pr-commit-checks-ccccccc')).toBeNull();
  // "All commits" is outside the groups.
  expect(screen.getAllByRole('group')).toHaveLength(2);
});

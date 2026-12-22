import type { PRCommit } from '@funny/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';

import { PRCommitSelect } from './PRCommitSelect';

const commits = Array.from({ length: 114 }, (_, index): PRCommit => ({
  sha: index.toString(16).padStart(40, '0'),
  message: `fix(client): commit ${index + 1} with a title that is much longer than the width of the menu it is listed in`,
  author: { login: 'octocat', avatar_url: '' },
  date: '2026-12-21T12:00:00Z',
}));

function CommitSelectHarness() {
  const [value, setValue] = useState('all');
  return <PRCommitSelect commits={commits} value={value} onValueChange={setValue} />;
}

const meta = {
  title: 'Pull Requests/PRCommitSelect',
  component: CommitSelectHarness,
} satisfies Meta<typeof CommitSelectHarness>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A squash commit with more commits than the menu can show: the list scrolls to the last one. */
export const ManyCommits: Story = {
  play: async ({ canvasElement }) => {
    const trigger = within(canvasElement).getByTestId('pr-detail-commit-select');
    await userEvent.click(trigger);
    const list = await within(canvasElement.ownerDocument.body).findByRole('listbox');

    await waitFor(() => expect(list.clientHeight).toBeGreaterThan(0));
    await expect(list.scrollHeight).toBeGreaterThan(list.clientHeight);
    await expect(getComputedStyle(list).overflowY).toBe('auto');
    // Long titles are cut with an ellipsis, not by the edge of the menu.
    await expect(list.scrollWidth).toBe(list.clientWidth);

    list.scrollTop = list.scrollHeight;
    await expect(list.scrollTop).toBeGreaterThan(0);
    await waitFor(() => {
      const last = within(list).getAllByRole('option').at(-1)!.getBoundingClientRect();
      expect(last.bottom).toBeLessThanOrEqual(list.getBoundingClientRect().bottom + 1);
    });
  },
};

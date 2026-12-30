import type { Meta, StoryObj } from '@storybook/react-vite';
import { MemoryRouter } from 'react-router-dom';

import '@/i18n/config';
import { expect } from 'storybook/test';

import { CommitChip } from '@/components/CommitChip';
import { GitStatsChip } from '@/components/git/GitStatsChip';
import { IssueChip } from '@/components/IssueChip';
import { PRBadge } from '@/components/PRBadge';
import { TooltipProvider } from '@/components/ui/tooltip';
// Sets the chips' size (`--chip-icon-size`), as in the app.
import '@/stores/settings-store';

const PROJECT_ID = 'chip-focus-project';
const PR_URL = 'https://github.com/acme/app/pull/83';

/** Focus as the keyboard does, so the browser matches `:focus-visible`. */
function focusVisible(element: HTMLElement) {
  // SAFETY: `focusVisible` is in the HTML standard; TypeScript's DOM types do not have it yet.
  element.focus({ focusVisible: true } as FocusOptions);
}

const outlineOf = (element: Element | null) => {
  if (!element) throw new Error('No element to read the outline of');
  const { outlineStyle, outlineOffset } = getComputedStyle(element);
  return outlineStyle === 'none' ? 'none' : outlineOffset;
};

const meta = {
  title: 'UI/Chip focus',
  parameters: { layout: 'padded' },
  decorators: [
    (Story) => (
      <MemoryRouter>
        <TooltipProvider>
          <Story />
        </TooltipProvider>
      </MemoryRouter>
    ),
  ],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Tab through them: the ring goes around the whole chip for its main control,
 * and inside the chip for its GitHub arrow or for one stat of a group.
 */
export const KeyboardFocus: Story = {
  render: () => (
    <div className="flex w-fit flex-col items-start gap-4 p-4">
      <PRBadge prNumber={83} prUrl={PR_URL} projectId={PROJECT_ID} data-testid="focus-pr" />
      <IssueChip
        number={12}
        projectId={PROJECT_ID}
        githubUrl="https://github.com/acme/app/issues/12"
        data-testid="focus-issue"
      />
      <CommitChip
        sha="abc1234def"
        url="https://github.com/acme/app/commit/abc1234def"
        data-testid="focus-commit"
      />
      <GitStatsChip
        gitStatus={{
          threadId: 't1',
          branchKey: `${PROJECT_ID}:feat`,
          state: 'dirty',
          dirtyFileCount: 2,
          unpushedCommitCount: 1,
          unpulledCommitCount: 0,
          hasRemoteBranch: true,
          isMergedIntoBase: false,
          linesAdded: 10,
          linesDeleted: 3,
          prNumber: 83,
          prState: 'OPEN',
          prUrl: PR_URL,
        }}
        id="t1"
        testIdPrefix="focus-group"
        prTestId="focus-group-pr"
        projectId={PROJECT_ID}
      />
    </div>
  ),
  play: async ({ canvas }) => {
    for (const id of ['focus-pr', 'focus-issue', 'focus-commit']) {
      const main = canvas.getByTestId(id);
      const chip = main.closest('[data-slot="badge"]');
      focusVisible(main);
      await expect([outlineOf(chip), outlineOf(main)]).toEqual(['1px', 'none']);
    }

    const arrow = canvas.getByTestId('focus-pr-external');
    focusVisible(arrow);
    await expect([outlineOf(arrow.closest('[data-slot="badge"]')), outlineOf(arrow)]).toEqual([
      'none',
      '-1px',
    ]);

    // One stat of several: the chip is not only the pull request's.
    const grouped = canvas.getByTestId('focus-group-pr');
    focusVisible(grouped);
    await expect([outlineOf(grouped.closest('[data-slot="badge"]')), outlineOf(grouped)]).toEqual([
      'none',
      '-1px',
    ]);
  },
};

import type { Meta, StoryObj } from '@storybook/react-vite';

import '@/i18n/config';
import { BranchBadge } from '@/components/BranchBadge';
import {
  BranchChanges,
  BranchHoverCardContent,
  BranchLine,
  BranchState,
  UpdatedTime,
} from '@/components/BranchDetailCard';
import { Button } from '@/components/ui/button';
import { HoverCard, HoverCardTrigger } from '@/components/ui/hover-card';
// Sets the chips' size (`--chip-icon-size`), as in the app.
import '@/stores/settings-store';

const meta = {
  title: 'Git/BranchLine',
  component: BranchLine,
  parameters: { layout: 'padded' },
  args: {
    chip: { branch: 'master', inWorktree: true },
    githubUrl: 'https://github.com/acme/funny/tree/master',
    children: (
      <>
        <BranchChanges files={25} linesAdded={552} linesDeleted={295} />
        <BranchState sync={{ state: 'ahead', ahead: 41, behind: 0 }} />
        <UpdatedTime at={Date.UTC(2026, 11, 25, 9, 6)} />
      </>
    ),
    action: <Button size="xs">Push</Button>,
    testId: 'branch-card',
  },
  render: (args) => (
    <HoverCard defaultOpen>
      <HoverCardTrigger asChild>
        <button type="button" data-testid="branch-card-trigger">
          <BranchBadge branch={args.chip?.branch ?? ''} size="xs" tooltip={false} />
        </button>
      </HoverCardTrigger>
      <BranchHoverCardContent side="bottom" align="start">
        <BranchLine {...args} />
      </BranchHoverCardContent>
    </HoverCard>
  ),
} satisfies Meta<typeof BranchLine>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The card is as wide as a short name needs. */
export const ShortName: Story = {};

/** Nothing to push or pull: the line alone. */
export const NoAction: Story = { args: { action: null } };

/** Past the card's cap only the name is cut; its tooltip has all of it. */
export const NameWiderThanTheCard: Story = {
  args: {
    chip: {
      branch:
        'funny/the-history-graph-shows-every-branch-of-the-repository-with-its-own-card-and-its-actions-ycPsoL',
    },
  },
};

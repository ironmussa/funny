import type { Meta, StoryObj } from '@storybook/react-vite';
import { FolderGit2 } from 'lucide-react';

import { BranchBadge } from '@/components/BranchBadge';
import { BranchDetailCard, BranchHoverCardContent } from '@/components/BranchDetailCard';
import { Button } from '@/components/ui/button';
import { HoverCard, HoverCardTrigger } from '@/components/ui/hover-card';
import { withSampleProject } from '@/data/projects/testing';

const meta = {
  title: 'Git/BranchDetailCard',
  component: BranchDetailCard,
  parameters: { layout: 'padded' },
  args: {
    branch: 'master',
    projectId: 'proj-1',
    icon: FolderGit2,
    status: 'Local only',
    githubUrl: null,
    actions: <Button size="sm">Publish</Button>,
    testId: 'branch-card',
  },
  render: (args) => {
    withSampleProject();
    return (
      <HoverCard defaultOpen>
        <HoverCardTrigger asChild>
          <button type="button" data-testid="branch-card-trigger">
            <BranchBadge branch={args.branch} size="xs" tooltip={false} />
          </button>
        </HoverCardTrigger>
        <BranchHoverCardContent side="bottom" align="start">
          <BranchDetailCard {...args} />
        </BranchHoverCardContent>
      </HoverCard>
    );
  },
} satisfies Meta<typeof BranchDetailCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The card is as wide as a short name needs. */
export const ShortName: Story = {};

/** The card grows, so the name stays on one line beside its project. */
export const LongName: Story = {
  args: { branch: 'funny/matt-pollock-architectural-review-skill-ycPsoL' },
};

/** Past the card's cap the branch goes to its own line, and wraps only if it must. */
export const NameWiderThanTheCard: Story = {
  args: {
    branch:
      'funny/the-history-graph-shows-every-branch-of-the-repository-with-its-own-card-and-its-actions-ycPsoL',
  },
};

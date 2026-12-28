import type { Meta, StoryObj } from '@storybook/react-vite';
import { MemoryRouter } from 'react-router-dom';

import '@/i18n/config';
import { buildThread } from '@/data/threads/testing';

import { MissingWorktreeNotice } from './MissingWorktreeNotice';
import { ReadOnlyThreadNotice } from './ReadOnlyThreadNotice';

/** What a read-only thread shows about it: over its composer, and once its worktree is gone. */
const meta = {
  title: 'Thread/Read-only thread',
  decorators: [
    (Story) => (
      <MemoryRouter>
        <div className="bg-background w-[640px]">
          <Story />
        </div>
      </MemoryRouter>
    ),
  ],
} satisfies Meta;

export default meta;

const thread = buildThread({
  id: 't1',
  projectId: 'p1',
  title: '[Auto] Slow operations and frozen screens',
  mode: 'worktree',
  status: 'completed',
  readOnly: true,
});

/** Above the composer. */
export const OverTheComposer: StoryObj = {
  render: () => <ReadOnlyThreadNotice thread={thread} />,
};

/** In place of the composer, once funny removed its worktree. */
export const WorktreeRemoved: StoryObj = {
  render: () => (
    <MissingWorktreeNotice
      thread={thread}
      state={{
        state: 'integrated',
        worktreePath: null,
        branch: null,
        baseBranch: 'master',
        headCommit: null,
        recoverable: false,
        remoteOnly: false,
      }}
      loading={false}
      failed={false}
      isOwner
    />
  ),
};

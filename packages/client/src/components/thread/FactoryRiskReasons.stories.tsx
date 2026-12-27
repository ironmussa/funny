import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';

import '@/i18n/config';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { buildFactoryRun } from '@/data/factory/testing';

import { FactoryRiskReasons } from './FactoryRiskReasons';
import { FactoryRunText } from './FactoryRunText';

const SHA = '5e153fd2898c5690aa9f144f3cf810264faeff01';
const RUN = buildFactoryRun({
  issueNumber: 782,
  state: 'waiting_human',
  prUrl: 'https://github.com/acme/app/pull/808',
});

const STREAM = 'packages/client/src/__tests__/components/MessageStream.test.tsx';
const REASONS = [
  '1511 changed lines outside tests and docs (more than 400)',
  'touches a sensitive path: packages/server/src/db/migrate.ts (**/migrate.ts)',
  'test-file-removed in packages/client/src/__tests__/components/MemoizedMessageList.test.tsx: test file deleted',
  ...[
    'MessageStream sticky bottom',
    'isolates the thread scroller from browser anchoring and overscroll chaining',
    'remeasures and restores a bottom-pinned virtual stream after its viewport resizes',
    'coalesces rapid viewport resizes during pane animation into a single remeasure',
    'keeps the viewport pinned when streamed message content grows',
    'does not force-scroll streamed content when the viewport is no longer pinned',
    'a small user scroll up inside the sticky threshold releases the bottom pin',
    'cancels pending sticky-bottom frames when the user scrolls up during streaming',
    'restores a bottom-pinned long thread after visiting a shorter thread',
    'restores independent non-bottom scroll positions per thread',
  ].map((title) => `test-case-removed in ${STREAM}: ${title}`),
  'and 31 more',
];

const meta = {
  title: 'Factory/Risk reasons',
  component: FactoryRiskReasons,
  args: { reasons: REASONS, prUrl: 'https://github.com/acme/app/pull/808', testId: 'risk' },
} satisfies Meta<typeof FactoryRiskReasons>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The approval dialog of a change that removes many tests: only the reasons scroll. */
export const InApprovalDialog: Story = {
  render: (args) => (
    <ConfirmDialog
      open
      title="Merge this high-risk change?"
      description={
        <FactoryRunText
          text="The factory will merge commit 5e153fd of issue #782 once its checks, review and regression proof still pass. A new commit on the branch needs a new approval."
          run={RUN}
          projectId="p1"
          commits={[SHA]}
          onGitHub
        />
      }
      details={<FactoryRiskReasons {...args} />}
      confirmLabel="Approve and merge"
      variant="default"
      onCancel={fn()}
      onConfirm={fn()}
    />
  ),
};

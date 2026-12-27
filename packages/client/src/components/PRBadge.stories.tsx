import type { GitStatusInfo, MergeQueueEntry, MergeQueueEntryState, Thread } from '@funny/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { MemoryRouter } from 'react-router-dom';

import '@/i18n/config';
import { GitStatsChip } from '@/components/git/GitStatsChip';
import { ThreadPrSummary } from '@/components/thread/ThreadPrChip';
import { HOVER_CARD_SURFACE } from '@/components/ui/hover-card';
import { TooltipProvider } from '@/components/ui/tooltip';
import { mergeQueueQuery } from '@/data/merge-queue/queries';
import { seedPR } from '@/data/pull-requests/queries';
import { getDataLayer } from '@/data/runtime';

import { PRBadge } from './PRBadge';

const PROJECT_ID = 'pr-badge-project';
const prUrl = (number: number) => `https://github.com/acme/app/pull/${number}`;

interface Row {
  label: string;
  number: number;
  state: NonNullable<GitStatusInfo['prState']>;
  /** Its state in the merge queue, when it is there. */
  queued?: MergeQueueEntryState;
}

const ROWS: Row[] = [
  { label: 'Open', number: 11, state: 'OPEN' },
  { label: 'In the merge queue', number: 12, state: 'OPEN', queued: 'awaiting_checks' },
  { label: 'In the queue, cannot merge', number: 13, state: 'OPEN', queued: 'unmergeable' },
  { label: 'Merged', number: 14, state: 'MERGED' },
  { label: 'Closed', number: 15, state: 'CLOSED' },
];

const queueEntry = (
  number: number,
  position: number,
  state: MergeQueueEntryState,
): MergeQueueEntry => ({
  position,
  state,
  enqueuedAt: '2026-12-27T00:00:00.000Z',
  estimatedSecondsToMerge: position * 180,
  solo: false,
  enqueuer: null,
  pr: { number, title: 'Fix it', url: prUrl(number), author: null, headRefName: 'fix' },
  headSha: null,
  checksState: 'pending',
  checks: [],
});

function seedRows() {
  for (const { number, state } of ROWS) {
    seedPR(PROJECT_ID, number, {
      detail: {
        number,
        title: 'feat(client): show the merge queue on the PR chip',
        body: '',
        state: state === 'OPEN' ? 'open' : 'closed',
        draft: false,
        merged: state === 'MERGED',
        mergeable_state: 'mergeable',
        html_url: prUrl(number),
        additions: 208,
        deletions: 50,
        changed_files: 13,
        commits: 1,
        head: { ref: 'feat/queue', sha: 'abc1234' },
        base: { ref: 'master' },
        user: null,
        review_decision: null,
        checks: [],
        checks_passed: 0,
        checks_failed: 0,
        checks_pending: 0,
        created_at: '2026-12-27T00:00:00.000Z',
        updated_at: '2026-12-27T00:00:00.000Z',
      },
    });
  }
  getDataLayer().queryClient.setQueryData(mergeQueueQuery(PROJECT_ID, null).queryKey, {
    branch: 'master',
    enabled: true,
    url: null,
    entries: ROWS.flatMap(({ number, queued }) => (queued ? [{ number, queued }] : [])).map(
      ({ number, queued }, index) => queueEntry(number, index + 1, queued),
    ),
  });
}

const gitStatusOf = ({ number, state }: Row): GitStatusInfo => ({
  threadId: `t${number}`,
  branchKey: `${PROJECT_ID}:feat/queue`,
  state: 'pushed',
  dirtyFileCount: 0,
  unpushedCommitCount: 0,
  unpulledCommitCount: 0,
  hasRemoteBranch: true,
  isMergedIntoBase: false,
  linesAdded: 0,
  linesDeleted: 0,
  prNumber: number,
  prState: state,
  prUrl: prUrl(number),
});

const threadOf = ({ number }: Row): Thread => ({
  id: `t${number}`,
  projectId: PROJECT_ID,
  userId: 'user-1',
  title: 'Merge queue',
  mode: 'worktree',
  status: 'completed',
  stage: 'in_progress',
  provider: 'claude',
  permissionMode: 'autoEdit',
  model: 'sonnet',
  branch: 'feat/queue',
  baseBranch: 'master',
  cost: 0,
  runtime: 'local',
  source: 'web',
  createdAt: '2026-12-27T00:00:00.000Z',
  updatedAt: '2026-12-27T00:00:00.000Z',
});

const meta = {
  title: 'Git/PRBadge',
  component: PRBadge,
  parameters: { layout: 'padded' },
  args: { prNumber: 12 },
  beforeEach: seedRows,
  decorators: [
    (Story) => (
      <MemoryRouter>
        <TooltipProvider>
          <Story />
        </TooltipProvider>
      </MemoryRouter>
    ),
  ],
} satisfies Meta<typeof PRBadge>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Each state of a PR in the chip, a compact thread row's icon and the thread's card. */
export const AllStates: Story = {
  render: () => (
    <div className="flex w-fit flex-col gap-4 p-4 text-sm" data-testid="pr-badge-states">
      {ROWS.map((row) => (
        <div key={row.number} className="flex items-center gap-6">
          <span className="text-muted-foreground w-48">{row.label}</span>
          <span className="w-20">
            <PRBadge
              prNumber={row.number}
              prState={row.state}
              prUrl={prUrl(row.number)}
              projectId={PROJECT_ID}
              data-testid={`pr-badge-${row.number}`}
            />
          </span>
          <GitStatsChip
            iconsOnly
            gitStatus={gitStatusOf(row)}
            id={`t${row.number}`}
            testIdPrefix="thread-git"
            prTestId={`thread-pr-badge-${row.number}`}
            projectId={PROJECT_ID}
          />
          <div className={HOVER_CARD_SURFACE}>
            <div className="p-3 text-xs">
              <ThreadPrSummary
                thread={threadOf(row)}
                gitStatus={gitStatusOf(row)}
                onOpened={() => {}}
              />
            </div>
          </div>
        </div>
      ))}
    </div>
  ),
};

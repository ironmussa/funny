import type { Meta, StoryObj } from '@storybook/react-vite';

import '@/i18n/config';
import type { GraphEntry } from '@/components/commit-graph/graph-entry';
import { GraphCommitRow, type GraphCommitRowProps } from '@/components/commit-graph/GraphCommitRow';
import { TooltipProvider } from '@/components/ui/tooltip';

const noop = () => {};

const entry: GraphEntry = {
  hash: 'abc1234567',
  shortHash: 'abc1234',
  author: 'Dev',
  authorEmail: 'dev@example.com',
  authoredAt: 0,
  committer: 'Dev',
  committerEmail: 'dev@example.com',
  committedAt: '2026-12-26T00:00:00.000Z',
  message: 'feat(client): the automation list shows what is off too',
  body: '',
  parentHashes: ['p1'],
  refs: [],
  headBranch: null,
};

const base: GraphCommitRowProps = {
  entry,
  graphRow: { commitLane: 0, nodeColor: 0, segments: [] },
  laneCount: 1,
  gutterWidth: 24,
  graphViewportWidth: 24,
  graphScrollLeft: 0,
  selected: false,
  avatarUrl: undefined,
  committerAvatarUrl: undefined,
  githubBrowseBaseUrl: 'https://github.com/o/r',
  effectiveThreadId: undefined,
  projectModeId: null,
  onAfterAction: noop,
  onCreateThreadFromBranch: null,
  branchSummaryByName: new Map(),
  branchActionInProgress: null,
  onPushBranch: noop,
  onPullCurrentBranch: noop,
  rebaseEvents: [],
  onSelectRebaseEvent: noop,
  forkedFromRefLabel: null,
  parentLabel: null,
  branchColorByLabel: new Map(),
  unpushed: true,
  unpulled: false,
  searchQuery: '',
  threadBranch: null,
  defaultBranch: null,
  transform: 0,
  rowHeight: 28,
  onSelect: noop,
};

const meta = {
  title: 'Components/GraphCommitRow',
  component: GraphCommitRow,
  parameters: { layout: 'padded' },
  args: { row: base, shared: base },
  decorators: [
    (Story) => (
      <TooltipProvider>
        <div className="relative h-16 w-[480px]">
          <Story />
        </div>
      </TooltipProvider>
    ),
  ],
} satisfies Meta<typeof GraphCommitRow>;

export default meta;
type Story = StoryObj<typeof meta>;

export const NotPushed: Story = {};

/** A squash merge not pushed yet: its pull request and the count share one chip. */
export const SquashNotPushed: Story = {
  args: {
    row: {
      ...base,
      entry: {
        ...entry,
        squash: { pullRequest: 747, title: entry.message, commits: ['one', 'two', 'three'] },
      },
    },
  },
};

/** A branch's PR, uncommitted lines and unpushed count share one chip, like a kanban card's. */
export const BranchWithEverything: Story = {
  args: {
    row: {
      ...base,
      rowHeight: 60,
      unpushedCount: 22,
      entry: {
        ...entry,
        refs: [
          {
            name: 'funny/hilo-yaml',
            kind: 'local',
            pullRequest: { number: 746, state: 'MERGED', url: 'https://github.com/o/r/pull/746' },
          },
        ],
      },
      branchUncommittedStats: new Map([
        [
          'funny/hilo-yaml',
          {
            branch: 'funny/hilo-yaml',
            worktreePath: '/worktrees/hilo-yaml',
            isCurrent: false,
            filesChanged: 35,
            linesAdded: 639,
            linesDeleted: 90,
          },
        ],
      ]),
    },
  },
};

/**
 * The hover shows what a click opens: the title line alone, the first branch's
 * line alone (it opens that branch's changes), or the whole row from the second
 * one, whose click opens the commit.
 */
export const HoverPerLine: Story = {
  args: {
    shared: { ...base, onSelectUncommittedBranch: noop },
    row: {
      ...BranchWithEverything.args!.row!,
      rowHeight: 82,
      entry: {
        ...entry,
        refs: [
          { name: 'funny/hilo-yaml', kind: 'local' },
          { name: 'funny/clean', kind: 'local' },
        ],
      },
    },
  },
};

/** The open thread's branch: its chip, its arrow and the author's node are black, or white on a dark theme. */
export const ThreadBranch: Story = {
  decorators: [
    // One light theme and one dark.
    (Story) => (
      <>
        {['theme-monochrome', 'theme-one-dark'].map((theme) => (
          <div key={theme} className={`${theme} bg-background text-foreground relative h-16`}>
            <Story />
          </div>
        ))}
      </>
    ),
  ],
  args: {
    row: {
      ...BranchWithEverything.args!.row!,
      // `base` is spread in the row too, so the row's own value is the one read.
      ...{ threadBranch: 'funny/hilo-yaml' },
      graphRow: {
        commitLane: 0,
        nodeColor: 0,
        segments: [{ fromLane: 0, fromY: 0, toLane: 0, toY: 1, color: 0 }],
      },
    },
  },
};

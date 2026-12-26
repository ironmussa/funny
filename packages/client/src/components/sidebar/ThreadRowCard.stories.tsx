import type { ActionRun, GitStatusInfo, Job, PRDetail, Thread, Watcher } from '@funny/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { MemoryRouter } from 'react-router-dom';

import '@/i18n/config';
import { BRANCH_CARD_WIDTH } from '@/components/BranchDetailCard';
import { HOVER_CARD_SURFACE } from '@/components/ui/hover-card';
import { TooltipProvider } from '@/components/ui/tooltip';
import { seedBackgroundActivity } from '@/data/background/testing';
import { actionRunsQuery } from '@/data/github-actions/queries';
import { seedPR } from '@/data/pull-requests/queries';
import { getDataLayer } from '@/data/runtime';
import { cn } from '@/lib/utils';
import { useBrowserLiveThreadsStore } from '@/stores/browser-live-threads-store';
import { useDesktopPanelStore } from '@/stores/desktop-panel-store';
import { useDeviceUsageStore } from '@/stores/device-usage-store';

import { ThreadItem } from './ThreadItem';
import { ThreadRowCardContent } from './ThreadRowCard';

const MINUTE = 60_000;
const PROJECT_ID = 'card-project';
const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE).toISOString();

function makeThread(id: string, overrides: Partial<Thread> = {}): Thread {
  return {
    id,
    projectId: PROJECT_ID,
    userId: 'user-1',
    title: 'show difficulty by level in play order',
    mode: 'worktree',
    worktreePath: `/worktrees/${id}`,
    status: 'completed',
    stage: 'in_progress',
    provider: 'claude',
    permissionMode: 'autoEdit',
    model: 'sonnet',
    branch: 'feat/difficulty-by-level',
    baseBranch: 'master',
    cost: 0,
    runtime: 'local',
    source: 'web',
    createdAt: ago(90),
    updatedAt: ago(12),
    ...overrides,
  };
}

function makeGit(overrides: Partial<GitStatusInfo> = {}): GitStatusInfo {
  return {
    threadId: 'card',
    branchKey: `${PROJECT_ID}:feat/difficulty-by-level`,
    state: 'pushed',
    dirtyFileCount: 0,
    unpushedCommitCount: 0,
    unpulledCommitCount: 0,
    hasRemoteBranch: true,
    isMergedIntoBase: false,
    linesAdded: 0,
    linesDeleted: 0,
    ...overrides,
  };
}

const prUrl = (number: number) => `https://github.com/ironmussa/aries/pull/${number}`;

const withPr = (number: number, prState: GitStatusInfo['prState'] = 'OPEN') => ({
  prNumber: number,
  prState,
  prUrl: prUrl(number),
});

function makePr(number: number, overrides: Partial<PRDetail> = {}): PRDetail {
  return {
    number,
    title: 'feat(metrics): show difficulty by level in play order',
    body: '',
    state: 'open',
    draft: false,
    merged: false,
    mergeable_state: 'mergeable',
    html_url: prUrl(number),
    additions: 88,
    deletions: 14,
    changed_files: 4,
    commits: 1,
    head: { ref: 'feat/difficulty-by-level', sha: 'abc1234' },
    base: { ref: 'master' },
    user: null,
    review_decision: null,
    checks: [],
    checks_passed: 0,
    checks_failed: 0,
    checks_pending: 0,
    created_at: ago(60),
    updated_at: ago(12),
    ...overrides,
  };
}

function makeRun(id: number, overrides: Partial<ActionRun>): ActionRun {
  return {
    id,
    name: 'CI',
    display_title: 'feat(metrics): show difficulty by level in play order',
    run_number: id,
    run_attempt: 1,
    event: 'pull_request',
    status: 'in_progress',
    conclusion: null,
    head_branch: 'feat/actions',
    head_sha: 'abc1234',
    html_url: `https://github.com/ironmussa/aries/actions/runs/${id}`,
    actor: null,
    pull_request_number: 25,
    created_at: ago(4),
    run_started_at: ago(4),
    updated_at: ago(1),
    ...overrides,
  };
}

function makeJob(id: string, threadId: string, overrides: Partial<Job> = {}): Job {
  return {
    id,
    threadId,
    userId: 'user-1',
    command: 'cd packages/client && bunx storybook dev -p 6127 --ci --no-open',
    cwd: null,
    label: 'Storybook (6127)',
    pid: 1031587,
    logPath: '/tmp/job.log',
    exitPath: '/tmp/job.exit',
    status: 'running',
    exitCode: null,
    startedAt: ago(8),
    updatedAt: ago(8),
    ...overrides,
  };
}

function makeWatcher(id: string, threadId: string, label: string, minutes: number): Watcher {
  return {
    id,
    threadId,
    userId: 'user-1',
    key: id,
    label,
    nextWakeAt: Date.now() + minutes * MINUTE,
    lastDelayMs: MINUTE,
    wakeCount: 0,
    maxWakes: 20,
    deadline: null,
    status: 'pending',
    createdAt: ago(5),
    updatedAt: ago(5),
  };
}

interface CardState {
  label: string;
  thread: Thread;
  gitStatus?: GitStatusInfo;
  status?: string;
  projectName?: string;
}

const EVERYTHING: CardState = {
  label: 'Everything at once',
  status: 'Running · 3m',
  thread: makeThread('everything', {
    status: 'running',
    branch: 'feat/actions',
    createdBy: 'pipeline',
    source: 'factory',
  }),
  gitStatus: makeGit({
    ...withPr(25),
    state: 'dirty',
    dirtyFileCount: 7,
    linesAdded: 240,
    linesDeleted: 31,
    unpushedCommitCount: 2,
    unpulledCommitCount: 1,
  }),
};

const SECTIONS: Array<{ title: string; states: CardState[] }> = [
  {
    title: 'Whole card',
    states: [
      EVERYTHING,
      {
        label: 'Local thread, pull request open',
        thread: makeThread('local', { mode: 'local', worktreePath: undefined }),
        gitStatus: makeGit(withPr(25)),
      },
      { label: 'No git status yet', thread: makeThread('no-git') },
    ],
  },
  {
    title: 'Status',
    states: [
      { label: 'Running', status: 'Running · 3m', thread: makeThread('running') },
      { label: 'Waiting', status: 'Waiting for input · 5m', thread: makeThread('waiting') },
      { label: 'Failed', status: 'Failed · 2h', thread: makeThread('failed') },
    ],
  },
  {
    title: 'Branch and changes',
    states: [
      { label: 'Synced', thread: makeThread('synced'), gitStatus: makeGit() },
      {
        label: 'Ahead',
        thread: makeThread('ahead'),
        gitStatus: makeGit({ state: 'unpushed', unpushedCommitCount: 3 }),
      },
      {
        label: 'Behind',
        thread: makeThread('behind'),
        gitStatus: makeGit({ unpulledCommitCount: 4 }),
      },
      {
        label: 'Diverged',
        thread: makeThread('diverged'),
        gitStatus: makeGit({ unpushedCommitCount: 3, unpulledCommitCount: 4 }),
      },
      {
        label: 'Local only, with changes',
        thread: makeThread('local-only'),
        gitStatus: makeGit({
          state: 'dirty',
          hasRemoteBranch: false,
          dirtyFileCount: 48,
          linesAdded: 5604,
          linesDeleted: 1137,
        }),
      },
      {
        label: 'Changes of the project folder',
        thread: makeThread('folder-changes', { mode: 'local', worktreePath: undefined }),
        gitStatus: makeGit({
          state: 'dirty',
          dirtyFileCount: 1,
          linesAdded: 12,
          linesDeleted: 3,
        }),
      },
      {
        label: 'Long names',
        projectName: 'a-project-with-a-rather-long-name',
        thread: makeThread('long', {
          branch: 'funny/refactor-the-entire-authentication-system-to-use-rotating-refresh-tokens',
        }),
        gitStatus: makeGit(),
      },
    ],
  },
  {
    title: 'Pull request',
    states: [
      { label: 'Draft', thread: makeThread('pr-draft'), gitStatus: makeGit(withPr(26)) },
      {
        label: 'Merged',
        thread: makeThread('pr-merged'),
        gitStatus: makeGit(withPr(27, 'MERGED')),
      },
      {
        label: 'Closed',
        thread: makeThread('pr-closed'),
        gitStatus: makeGit(withPr(28, 'CLOSED')),
      },
      { label: 'Long title', thread: makeThread('pr-long'), gitStatus: makeGit(withPr(29)) },
      {
        label: 'Details not available',
        thread: makeThread('pr-unknown'),
        gitStatus: makeGit(withPr(30)),
      },
    ],
  },
  {
    title: 'What it has running',
    states: [
      {
        label: 'GitHub Actions',
        thread: makeThread('actions', { branch: 'feat/actions' }),
        gitStatus: makeGit(withPr(25)),
      },
      { label: 'Commands', thread: makeThread('jobs'), gitStatus: makeGit() },
      { label: 'Watchers', thread: makeThread('watchers'), gitStatus: makeGit() },
    ],
  },
  {
    title: 'Notes',
    states: [
      {
        label: 'Browser, desktop and device',
        thread: makeThread('surfaces'),
        gitStatus: makeGit(),
      },
      {
        label: 'Scratch',
        thread: makeThread('scratch', {
          projectId: '',
          isScratch: true,
          mode: 'local',
          branch: undefined,
          worktreePath: undefined,
        }),
      },
      {
        label: 'Issue factory',
        thread: makeThread('factory', { source: 'factory' }),
        gitStatus: makeGit(),
      },
      {
        label: 'Created by an agent',
        thread: makeThread('created-by', { createdBy: 'pipeline' }),
        gitStatus: makeGit(),
      },
      {
        label: 'Worktree missing',
        thread: makeThread('missing'),
        gitStatus: makeGit({ worktreeMissing: true }),
      },
    ],
  },
];

/** What the cards read from the session: pull requests, runs, commands, watchers and live surfaces. */
function seedCards() {
  const prs = [
    makePr(25),
    makePr(26, { draft: true }),
    makePr(27, { state: 'closed', merged: true }),
    makePr(28, { state: 'closed' }),
    makePr(29, {
      title:
        'refactor(auth): move the whole authentication system to rotating refresh tokens and check the CSRF token on every write of the API',
      additions: 12_480,
      deletions: 9_312,
    }),
  ];
  for (const detail of prs) seedPR(PROJECT_ID, detail.number, { detail });
  getDataLayer().queryClient.setQueryData(actionRunsQuery(PROJECT_ID, null).queryKey, {
    runs: [
      makeRun(1, {}),
      makeRun(2, { name: 'E2E', status: 'queued', run_started_at: null, created_at: ago(1) }),
    ],
    total_count: 2,
    hasMore: false,
  });
  seedBackgroundActivity({
    jobs: ['everything', 'jobs'].flatMap((threadId) => [
      makeJob(`${threadId}-storybook`, threadId),
      makeJob(`${threadId}-tests`, threadId, {
        label: null,
        pid: null,
        command: 'bun run test',
        startedAt: ago(2),
      }),
    ]),
    watchers: ['everything', 'watchers'].flatMap((threadId) => [
      makeWatcher(`${threadId}-ci`, threadId, 'CI of the pull request', 2),
      makeWatcher(`${threadId}-review`, threadId, 'Approval of the pull request', 12),
    ]),
  });
  const surfaces = { everything: true, surfaces: true } as const;
  useBrowserLiveThreadsStore.setState({ byThread: surfaces });
  useDesktopPanelStore.setState({ usedBy: surfaces });
  useDeviceUsageStore.setState({ usedBy: surfaces });
}

const noop = () => {};

/** The card on its real surface, open and in the page's flow. */
function OpenCard({ thread, gitStatus, status, projectName = 'aries' }: CardState) {
  return (
    <div className={cn(HOVER_CARD_SURFACE, BRANCH_CARD_WIDTH)}>
      <ThreadRowCardContent
        thread={thread}
        gitStatus={gitStatus}
        details={{ projectName, projectColor: '#86c98a', gitStatus }}
        status={status}
        onOpened={noop}
      />
    </div>
  );
}

/**
 * The card a row of the thread list opens on hover: its status, project and
 * branch, git state, pull request, GitHub Actions runs, commands, watchers and
 * what the row's icons mean.
 */
const meta = {
  title: 'Sidebar/ThreadRowCard',
  component: ThreadRowCardContent,
  parameters: { layout: 'padded' },
  args: { thread: EVERYTHING.thread, onOpened: noop },
  beforeEach: seedCards,
  decorators: [
    (Story) => (
      <MemoryRouter>
        <TooltipProvider>
          <Story />
        </TooltipProvider>
      </MemoryRouter>
    ),
  ],
} satisfies Meta<typeof ThreadRowCardContent>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every state of the card, open, side by side. */
export const AllStates: Story = {
  render: () => (
    <div className="flex flex-col gap-8">
      {SECTIONS.map(({ title, states }) => (
        <section key={title} className="flex flex-col gap-3">
          <h2 className="text-sm font-medium">{title}</h2>
          <div className="flex flex-wrap items-start gap-6">
            {states.map((state) => (
              <div key={state.label} className="flex flex-col gap-1.5">
                <span className="text-muted-foreground text-xs">{state.label}</span>
                <OpenCard {...state} />
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  ),
};

/** One card with every part it can have. */
export const Everything: Story = {
  render: () => <OpenCard {...EVERYTHING} />,
};

/** The list's rows: hover one to open its card where the app opens it. */
export const OnHover: Story = {
  render: () => (
    <div className="bg-sidebar w-72 space-y-0.5">
      {SECTIONS[0].states.map(({ label, thread, gitStatus }) => (
        <ThreadItem
          key={thread.id}
          thread={{ ...thread, title: label }}
          projectPath="/repo"
          isSelected={false}
          onSelect={noop}
          onArchive={noop}
          onPin={noop}
          subtitle="aries"
          projectColor="#86c98a"
          compact="with-project"
          hoverCard
          gitStatus={gitStatus}
        />
      ))}
    </div>
  ),
};

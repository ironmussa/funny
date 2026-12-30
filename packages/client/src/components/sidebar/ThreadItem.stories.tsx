import type { GitStatusInfo, PRDetail, Thread } from '@funny/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { MemoryRouter } from 'react-router-dom';

import '@/i18n/config';
import { TooltipProvider } from '@/components/ui/tooltip';
import { seedBackgroundActivity } from '@/data/background/testing';
import { seedPR } from '@/data/pull-requests/queries';

import { ThreadItem } from './ThreadItem';

// ── Mock thread factory ───────────────────────────────────────────
function makeThread(overrides: Partial<Thread> = {}): Thread {
  return {
    id: 'thread-1',
    projectId: 'proj-1',
    userId: 'user-1',
    title: 'add the line diff github component to st…',
    mode: 'worktree',
    status: 'completed',
    stage: 'done',
    provider: 'claude',
    permissionMode: 'autoEdit',
    model: 'sonnet',
    branch: 'feat/inline-diff',
    baseBranch: 'master',
    cost: 0.12,
    runtime: 'local',
    source: 'web',
    createdAt: new Date(Date.now() - 57 * 60_000).toISOString(),
    updatedAt: new Date().toISOString(),
    completedAt: new Date(Date.now() - 55 * 60_000).toISOString(),
    lastAssistantMessage:
      "Now I have the 'DiffStats' component. Let me check how other stories handle that…",
    ...overrides,
  };
}

function makeGitStatus(overrides: Partial<GitStatusInfo> = {}): GitStatusInfo {
  return {
    threadId: 'thread-1',
    branchKey: 'proj-1:feat/inline-diff',
    state: 'dirty',
    dirtyFileCount: 48,
    unpushedCommitCount: 0,
    unpulledCommitCount: 0,
    hasRemoteBranch: false,
    isMergedIntoBase: false,
    linesAdded: 5604,
    linesDeleted: 1137,
    ...overrides,
  };
}

const PR_URL = 'https://github.com/ironmussa/funny/pull/641';

/** The pull request a compact row's card tells. */
const PR_DETAIL: PRDetail = {
  number: 641,
  title: 'feat(client): the line diff component of GitHub, in the stories and the review pane',
  body: '',
  state: 'open',
  draft: false,
  merged: false,
  mergeable_state: 'mergeable',
  html_url: PR_URL,
  additions: 706,
  deletions: 153,
  changed_files: 12,
  commits: 1,
  head: { ref: 'feat/inline-diff', sha: 'abc1234' },
  base: { ref: 'master' },
  user: null,
  review_decision: null,
  checks: [],
  checks_passed: 0,
  checks_failed: 0,
  checks_pending: 0,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

// ── Meta ──────────────────────────────────────────────────────────
const meta = {
  title: 'Sidebar/ThreadItem',
  component: ThreadItem,
  parameters: { layout: 'padded' },
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <MemoryRouter>
        <TooltipProvider>
          <div className="w-[280px] min-w-0">
            <Story />
          </div>
        </TooltipProvider>
      </MemoryRouter>
    ),
  ],
  args: {
    onSelect: () => {},
  },
  argTypes: {
    onSelect: { action: 'select' },
    onRename: { action: 'rename' },
    onArchive: { action: 'archive' },
    onPin: { action: 'pin' },
    onDelete: { action: 'delete' },
  },
} satisfies Meta<typeof ThreadItem>;

export default meta;
type Story = StoryObj<typeof meta>;

// ── Stories ───────────────────────────────────────────────────────

/** Completed thread with diff stats and snippet — matches the screenshot. */
export const CompletedWithDiffStats: Story = {
  name: 'Completed + Diff Stats',
  args: {
    thread: makeThread(),
    projectPath: '/home/user/projects/funny',
    isSelected: false,
    gitStatus: makeGitStatus(),
    subtitle: 'funny',
    projectColor: '#3b82f6',
  },
};

/** Selected state (highlighted background). */
export const Selected: Story = {
  name: 'Selected',
  args: {
    ...CompletedWithDiffStats.args,
    isSelected: true,
  },
};

/** Running thread — shows spinner icon and no archive/delete in menu. */
export const Running: Story = {
  name: 'Running',
  args: {
    thread: makeThread({
      id: 'thread-2',
      status: 'running',
      title: 'cuando estoy haciendo un commit desde …',
      lastAssistantMessage: 'Now let me add the live pro…',
      completedAt: undefined,
      createdAt: new Date(Date.now() - 3 * 60_000).toISOString(),
    }),
    projectPath: '/home/user/projects/funny',
    isSelected: false,
    gitStatus: makeGitStatus({
      threadId: 'thread-2',
      state: 'dirty',
      dirtyFileCount: 48,
      linesAdded: 5604,
      linesDeleted: 1137,
    }),
    subtitle: 'funny',
    projectColor: '#3b82f6',
  },
};

/** Setting up thread — shows spinner, no archive/delete. */
export const SettingUp: Story = {
  name: 'Setting Up',
  args: {
    thread: makeThread({
      id: 'thread-3',
      status: 'setting_up',
      title: 'refactor authentication module',
      lastAssistantMessage: undefined,
      completedAt: undefined,
    }),
    projectPath: '/home/user/projects/funny',
    isSelected: false,
  },
};

/** Pinned thread — shows pin icon instead of status icon. */
export const Pinned: Story = {
  name: 'Pinned',
  args: {
    thread: makeThread({
      pinned: true,
      title: 'fix: critical login bug',
      lastAssistantMessage: 'Fixed the authentication token refresh logic.',
    }),
    projectPath: '/home/user/projects/funny',
    isSelected: false,
    gitStatus: makeGitStatus({
      state: 'unpushed',
      unpushedCommitCount: 3,
      dirtyFileCount: 0,
      linesAdded: 42,
      linesDeleted: 18,
    }),
    subtitle: 'funny',
    projectColor: '#3b82f6',
  },
};

/** Failed thread status. */
export const Failed: Story = {
  name: 'Failed',
  args: {
    thread: makeThread({
      status: 'failed',
      title: 'add dark mode support',
      lastAssistantMessage: 'Error: Could not resolve dependency…',
    }),
    projectPath: '/home/user/projects/funny',
    isSelected: false,
    gitStatus: makeGitStatus({
      state: 'dirty',
      dirtyFileCount: 12,
      linesAdded: 200,
      linesDeleted: 50,
    }),
    subtitle: 'funny',
    projectColor: '#ef4444',
  },
};

/** Thread without project subtitle (used inside ProjectItem). */
export const WithoutSubtitle: Story = {
  name: 'Without Subtitle',
  args: {
    thread: makeThread({
      title: 'en toolbar de run command el output deb…',
      lastAssistantMessage: 'Let me query the logs to inv…',
    }),
    projectPath: '/home/user/projects/funny',
    isSelected: false,
    gitStatus: makeGitStatus(),
  },
};

/** Thread with no diff stats and no snippet — minimal row. */
export const MinimalRow: Story = {
  name: 'Minimal (no stats, no snippet)',
  args: {
    thread: makeThread({
      title: 'quick fix typo in readme',
      lastAssistantMessage: undefined,
    }),
    projectPath: '/home/user/projects/funny',
    isSelected: false,
  },
};

/** Thread with git status = pushed (no diff stats, just git icon). */
export const GitPushed: Story = {
  name: 'Git Pushed',
  args: {
    thread: makeThread({
      title: 'add user preferences endpoint',
      lastAssistantMessage: 'All tests passing. Ready to merge.',
    }),
    projectPath: '/home/user/projects/funny',
    isSelected: false,
    gitStatus: makeGitStatus({
      state: 'pushed',
      dirtyFileCount: 0,
      linesAdded: 0,
      linesDeleted: 0,
      unpushedCommitCount: 0,
      hasRemoteBranch: true,
    }),
    subtitle: 'funny',
    projectColor: '#22c55e',
  },
};

/** Thread with git status = merged. */
export const GitMerged: Story = {
  name: 'Git Merged',
  args: {
    thread: makeThread({
      title: 'feat: implement search functionality',
      lastAssistantMessage: 'Search feature merged into main.',
    }),
    projectPath: '/home/user/projects/funny',
    isSelected: false,
    gitStatus: makeGitStatus({
      state: 'merged',
      dirtyFileCount: 0,
      linesAdded: 0,
      linesDeleted: 0,
      unpushedCommitCount: 0,
      hasRemoteBranch: true,
      isMergedIntoBase: true,
    }),
    subtitle: 'funny',
    projectColor: '#a855f7',
  },
};

/** Created by an external agent (shows bot icon). */
export const CreatedByAgent: Story = {
  name: 'Created by Agent',
  args: {
    thread: makeThread({
      title: 'auto: update dependencies',
      createdBy: 'pipeline',
      lastAssistantMessage: 'Updated 12 packages to latest versions.',
    }),
    projectPath: '/home/user/projects/funny',
    isSelected: false,
    gitStatus: makeGitStatus({
      state: 'dirty',
      dirtyFileCount: 3,
      linesAdded: 45,
      linesDeleted: 30,
    }),
    subtitle: 'funny',
    projectColor: '#f59e0b',
  },
};

/** Long title that gets truncated. */
export const LongTitle: Story = {
  name: 'Long Title (truncated)',
  args: {
    thread: makeThread({
      title:
        'refactor the entire authentication system to use JWT tokens with refresh token rotation and implement proper CSRF protection across all API endpoints',
      lastAssistantMessage:
        'This is a very long assistant message that should also get truncated because the sidebar has limited width and we need to make sure everything stays on one line.',
    }),
    projectPath: '/home/user/projects/funny',
    isSelected: false,
    gitStatus: makeGitStatus(),
    subtitle: 'my-super-long-project-name-that-overflows',
    projectColor: '#3b82f6',
  },
};

/** Multiple thread items stacked to show a realistic list. */
export const ThreadList: Story = {
  name: 'Thread List (multiple)',
  render: (args) => (
    <div className="space-y-0.5">
      <ThreadItem
        {...args}
        thread={makeThread({
          id: 't1',
          title: 'add the line diff github component to st…',
          lastAssistantMessage: "Now I have the 'DiffStats' c…",
        })}
        isSelected={false}
        gitStatus={makeGitStatus({ threadId: 't1' })}
      />
      <ThreadItem
        {...args}
        thread={makeThread({
          id: 't2',
          status: 'running',
          title: 'cuando estoy haciendo un commit desde …',
          lastAssistantMessage: 'Now let me add the live pro…',
          completedAt: undefined,
          createdAt: new Date(Date.now() - 57 * 60_000).toISOString(),
        })}
        isSelected={false}
        gitStatus={makeGitStatus({ threadId: 't2' })}
      />
      <ThreadItem
        {...args}
        thread={makeThread({
          id: 't3',
          title: 'en toolbar de run command el output deb…',
          lastAssistantMessage: 'Let me query the logs to inv…',
          createdAt: new Date(Date.now() - 60 * 60_000).toISOString(),
          completedAt: new Date(Date.now() - 58 * 60_000).toISOString(),
        })}
        isSelected={false}
        gitStatus={makeGitStatus({ threadId: 't3' })}
      />
      <ThreadItem
        {...args}
        thread={makeThread({
          id: 't4',
          title: 'pudes revisar esto hilo http://127.0.0.1:51…',
          lastAssistantMessage: 'Encontre la causa. Aqui est…',
          createdAt: new Date(Date.now() - 2 * 60 * 60_000).toISOString(),
          completedAt: new Date(Date.now() - 118 * 60_000).toISOString(),
        })}
        isSelected={false}
        gitStatus={makeGitStatus({ threadId: 't4' })}
      />
      <ThreadItem
        {...args}
        thread={makeThread({
          id: 't5',
          title: 'npx storybook add @storybook/addon-a…',
          lastAssistantMessage: 'Both addons are installed a…',
          createdAt: new Date(Date.now() - 3 * 60 * 60_000).toISOString(),
          completedAt: new Date(Date.now() - 178 * 60_000).toISOString(),
        })}
        isSelected={false}
        gitStatus={makeGitStatus({ threadId: 't5' })}
      />
    </div>
  ),
  args: {
    thread: makeThread(),
    projectPath: '/home/user/projects/funny',
    isSelected: false,
    subtitle: 'funny',
    projectColor: '#3b82f6',
    gitStatus: makeGitStatus(),
  },
};

/** The sidebar's rows: one line, with the icons beside the title. */
export const CompactRows: Story = {
  beforeEach: () => {
    seedPR('proj-1', PR_DETAIL.number, { detail: PR_DETAIL });
    seedBackgroundActivity({
      jobs: [
        {
          id: 'job-1',
          threadId: 'worktree',
          userId: 'user-1',
          command: 'bun run dev',
          cwd: null,
          label: null,
          pid: null,
          logPath: '/tmp/job.log',
          exitPath: '/tmp/job.exit',
          status: 'running',
          exitCode: null,
          startedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
      watchers: [
        {
          id: 'watch-ci',
          threadId: 'worktree',
          userId: 'user-1',
          key: 'watch-ci',
          label: 'CI of the pull request',
          nextWakeAt: Date.now() + 2 * 60_000,
          lastDelayMs: 60_000,
          wakeCount: 0,
          maxWakes: 20,
          deadline: null,
          status: 'pending',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        {
          id: 'watch-review',
          threadId: 'worktree',
          userId: 'user-1',
          key: 'watch-review',
          label: 'Approval of the pull request',
          nextWakeAt: Date.now() + 12 * 60_000,
          lastDelayMs: 60_000,
          wakeCount: 0,
          maxWakes: 20,
          deadline: null,
          status: 'pending',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
    });
  },
  args: { thread: makeThread(), projectPath: '/repo', isSelected: false },
  render: (args) => (
    <div className="bg-sidebar space-y-0.5">
      <ThreadItem
        {...args}
        thread={makeThread({ id: 'local', mode: 'local', branch: 'main', title: 'Short title' })}
        compact="without-project"
        hoverCard
        gitStatus={makeGitStatus()}
      />
      <ThreadItem
        {...args}
        thread={makeThread({
          id: 'worktree',
          stage: 'in_progress',
          worktreePath: '/wt/inline-diff',
        })}
        subtitle="a-project-with-a-long-name"
        projectColor="#3b82f6"
        compact="without-project"
        hoverCard
        gitStatus={makeGitStatus({
          prNumber: 641,
          prState: 'OPEN',
          prUrl: PR_URL,
          unpushedCommitCount: 3,
        })}
        onArchive={() => {}}
        onPin={() => {}}
      />
      <ThreadItem
        {...args}
        thread={makeThread({ id: 'pinned', status: 'stopped' })}
        subtitle="funny"
        projectColor="#e879f9"
        compact="with-project"
        hoverCard
        gitStatus={makeGitStatus()}
        onArchive={() => {}}
        onPin={() => {}}
      />
      <ThreadItem
        {...args}
        thread={makeThread({ id: 'sandbox', runtime: 'sandbox', status: 'running' })}
        compact="without-project"
        hoverCard
        isSelected
      />
    </div>
  ),
};

/** The pin is right before the ⋮ (or the status or time at rest) in every row. */
export const PinnedRows: Story = {
  args: {
    thread: makeThread(),
    projectPath: '/home/user/projects/funny',
    isSelected: false,
    onSelect: () => {},
  },
  render: (args) => (
    <div className="bg-sidebar flex w-80 flex-col gap-1 p-2">
      {(
        [
          { id: 'idle', status: 'stopped', stage: 'in_progress' },
          { id: 'done', status: 'completed', stage: 'done' },
          { id: 'running', status: 'running', stage: 'in_progress' },
          { id: 'unpinned', status: 'stopped', stage: 'in_progress', pinned: false },
        ] as const
      ).map((row) => (
        <ThreadItem
          {...args}
          key={row.id}
          thread={makeThread({ pinned: true, title: `${row.id}: review the deploy`, ...row })}
          subtitle="funny"
          compact="with-project"
          onArchive={() => {}}
          onPin={() => {}}
        />
      ))}
    </div>
  ),
};

import type { Project, Thread, GitStatusInfo } from '@funny/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { MemoryRouter } from 'react-router-dom';

import { SidebarProvider } from '@/components/ui/sidebar';
import '@/i18n/config';
import { seedGitStatus } from '@/data/git/testing';
import { seedProjectCurrentBranches, withProjects } from '@/data/projects/testing';
import { seedProjectThreads, seedThreadIndex, withThreadIndex } from '@/data/threads/testing';
import { useAuthStore } from '@/stores/auth-store';
import { useProjectStore } from '@/stores/project-store';
import { useThreadStore } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';

import { ThreadSidebar } from './Sidebar';

/** Signed-in admin, closed settings and the given thread selection (rows seeded separately). */
function seedSessionAndSelection(selectedThreadId: string | null) {
  useThreadStore.setState({
    selectedThreadId,
    activeThread: null,
    setupProgressByThread: {},
  });
  useAuthStore.setState({
    user: { id: 'user-1', username: 'admin', displayName: 'Admin User', role: 'admin' },
    isAuthenticated: true,
    isLoading: false,
    activeOrgId: null,
    activeOrgName: null,
    activeOrgSlug: null,
  });
  useUIStore.setState({ settingsOpen: false });
}

// ── Mock factories ───────────────────────────────────────────────

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: 'proj-1',
    name: 'funny',
    path: '/home/user/projects/funny',
    color: '#3b82f6',
    userId: 'user-1',
    sortOrder: 0,
    createdAt: new Date(Date.now() - 7 * 24 * 60 * 60_000).toISOString(),
    ...overrides,
  };
}

function makeThread(overrides: Partial<Thread> = {}): Thread {
  return {
    id: 'thread-1',
    worktreePath: `/home/user/worktrees/${overrides.id ?? 'thread-1'}`,
    projectId: 'proj-1',
    userId: 'user-1',
    title: 'add the line diff github component to storybook',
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
    updatedAt: new Date(Date.now() - 57 * 60_000).toISOString(),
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

// ── Store seeders ────────────────────────────────────────────────

function seedDefault() {
  const projects: Project[] = [
    makeProject({
      id: 'proj-1',
      name: 'funny',
      color: '#3b82f6',
      path: '/home/user/projects/funny',
    }),
    makeProject({
      id: 'proj-2',
      name: 'api-server',
      color: '#ef4444',
      path: '/home/user/projects/api',
    }),
    makeProject({
      id: 'proj-3',
      name: 'design-system',
      color: '#a855f7',
      path: '/home/user/projects/ds',
    }),
  ];

  const threadsByProject = {
    'proj-1': [
      makeThread({
        id: 't1',
        projectId: 'proj-1',
        branch: 'feat/auth-refactor',
        status: 'running',
        title: 'refactor authentication module',
        lastAssistantMessage: 'Installing the new OAuth provider…',
        completedAt: undefined,
        createdAt: new Date(Date.now() - 3 * 60_000).toISOString(),
      }),
      makeThread({
        id: 't2',
        projectId: 'proj-1',
        title: 'add the line diff github component',
        createdAt: new Date(Date.now() - 57 * 60_000).toISOString(),
        completedAt: new Date(Date.now() - 55 * 60_000).toISOString(),
      }),
      makeThread({
        id: 't3',
        projectId: 'proj-1',
        title: 'fix login redirect after OAuth',
        lastAssistantMessage: 'The redirect URL was missing the callback path.',
        createdAt: new Date(Date.now() - 90 * 60_000).toISOString(),
        completedAt: new Date(Date.now() - 88 * 60_000).toISOString(),
      }),
    ],
    'proj-2': [
      makeThread({
        id: 't4',
        projectId: 'proj-2',
        title: 'add dark mode support',
        status: 'running',
        lastAssistantMessage: 'Updating CSS variables…',
        completedAt: undefined,
        createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
        branch: 'feat/dark-mode',
      }),
      makeThread({
        id: 't5',
        projectId: 'proj-2',
        branch: 'feat/node22',
        title: 'upgrade to Node 22',
        lastAssistantMessage: 'Updated package.json engines field.',
        createdAt: new Date(Date.now() - 3 * 60 * 60_000).toISOString(),
        completedAt: new Date(Date.now() - 178 * 60_000).toISOString(),
      }),
    ],
    'proj-3': [],
  } satisfies Record<string, Thread[]>;

  seedProjectCurrentBranches({ 'proj-1': 'master', 'proj-2': 'main' });
  useProjectStore.setState(
    withProjects({
      projects,
      expandedProjects: new Set(['proj-1', 'proj-2']),
      selectedProjectId: 'proj-1',
      initialized: true,
    }),
  );

  seedProjectThreads(threadsByProject);
  seedSessionAndSelection('t2');

  // Seed git status
  const [auth, inlineDiff] = threadsByProject['proj-1'];
  const [darkMode, node22] = threadsByProject['proj-2'];
  seedGitStatus([
    [inlineDiff, makeGitStatus()],
    [auth, makeGitStatus({ dirtyFileCount: 8, linesAdded: 120, linesDeleted: 30 })],
    [darkMode, makeGitStatus({ dirtyFileCount: 3, linesAdded: 80, linesDeleted: 10 })],
    [
      node22,
      makeGitStatus({
        state: 'pushed',
        dirtyFileCount: 0,
        linesAdded: 0,
        linesDeleted: 0,
        hasRemoteBranch: true,
      }),
    ],
  ]);
}

function seedEmpty() {
  useProjectStore.setState(
    withProjects({
      projects: [],
      expandedProjects: new Set<string>(),
      selectedProjectId: null,
      initialized: true,
    }),
  );
  seedThreadIndex({ threadsById: {}, threadIdsByProject: {} });
  seedSessionAndSelection(null);
  seedGitStatus([]);
}

// ── Wrapper ──────────────────────────────────────────────────────

function SidebarWrapper({ children }: { children: React.ReactNode }) {
  return (
    <MemoryRouter>
      <SidebarProvider>
        <div className="flex h-screen w-[280px] overflow-hidden">{children}</div>
      </SidebarProvider>
    </MemoryRouter>
  );
}

// ── Meta ─────────────────────────────────────────────────────────

const meta = {
  title: 'Sidebar/ThreadSidebar',
  component: ThreadSidebar,
  parameters: { layout: 'fullscreen' },
  tags: ['autodocs'],
} satisfies Meta<typeof ThreadSidebar>;

export default meta;
type Story = StoryObj<typeof meta>;

// ── Stories ──────────────────────────────────────────────────────

/** Full sidebar with projects, running and completed threads. */
export const Default: Story = {
  render: () => {
    seedDefault();
    return (
      <SidebarWrapper>
        <ThreadSidebar />
      </SidebarWrapper>
    );
  },
};

/** Empty state — no projects added yet. */
export const Empty: Story = {
  render: () => {
    seedEmpty();
    return (
      <SidebarWrapper>
        <ThreadSidebar />
      </SidebarWrapper>
    );
  },
};

/** Single project with only completed threads (no active). */
export const SingleProjectNoActive: Story = {
  name: 'Single Project (No Active)',
  render: () => {
    seedProjectCurrentBranches({ 'proj-1': 'master' });
    useProjectStore.setState(
      withProjects({
        projects: [makeProject({ id: 'proj-1', name: 'funny', color: '#3b82f6' })],
        expandedProjects: new Set(['proj-1']),
        selectedProjectId: 'proj-1',
        initialized: true,
      }),
    );
    const projThreads = [
      makeThread({ id: 't1', title: 'add the inline diff component' }),
      makeThread({
        id: 't2',
        title: 'fix login redirect',
        createdAt: new Date(Date.now() - 90 * 60_000).toISOString(),
        completedAt: new Date(Date.now() - 88 * 60_000).toISOString(),
      }),
      makeThread({
        id: 't3',
        title: 'upgrade dependencies',
        status: 'failed',
        createdAt: new Date(Date.now() - 3 * 60 * 60_000).toISOString(),
        completedAt: new Date(Date.now() - 178 * 60_000).toISOString(),
      }),
    ];
    useThreadStore.setState(
      withThreadIndex({
        threadsById: Object.fromEntries(projThreads.map((t) => [t.id, t])),
        threadIdsByProject: { 'proj-1': projThreads.map((t) => t.id) },
        selectedThreadId: 't1',
        activeThread: null,
        setupProgressByThread: {},
      }),
    );
    useAuthStore.setState({
      user: { id: 'user-1', username: 'jane', displayName: 'Jane Smith', role: 'user' },
      isAuthenticated: true,
      isLoading: false,
      activeOrgId: null,
      activeOrgName: null,
      activeOrgSlug: null,
    });
    useUIStore.setState({ settingsOpen: false });
    seedGitStatus([[projThreads[0], makeGitStatus()]]);
    return (
      <SidebarWrapper>
        <ThreadSidebar />
      </SidebarWrapper>
    );
  },
};

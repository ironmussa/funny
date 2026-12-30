import type {
  AutomationIssueFactoryRun,
  AutomationRun,
  AutomationRunIssue,
  InboxItem,
  Thread,
} from '@funny/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';

import '@/i18n/config';
import { ThreadItem } from '@/components/sidebar/ThreadItem';
import { TooltipProvider } from '@/components/ui/tooltip';

import { InboxRunList } from './InboxRunList';
import { InboxSearch } from './InboxSearch';
import { useInboxFilters } from './use-inbox-filters';
import { useInboxSelection } from './use-inbox-selection';

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

const TITLE = 'Daily triage of the errors in production';

function makeItem(
  id: string,
  hours: number,
  status: AutomationRun['status'] = 'completed',
  completedAt?: string,
  threadStatus: Thread['status'] = 'completed',
): InboxItem {
  return {
    automation: {
      id: 'auto-1',
      projectId: 'proj-1',
      userId: 'user-1',
      name: TITLE,
      prompt: '',
      schedule: '0 9 * * *',
      provider: 'claude',
      model: 'sonnet',
      mode: 'local',
      permissionMode: 'autoEdit',
      runsIn: 'worktree',
      enabled: true,
      maxRunHistory: 20,
      createdAt: hoursAgo(900),
      updatedAt: hoursAgo(900),
    },
    run: {
      id,
      automationId: 'auto-1',
      threadId: `thread-${id}`,
      status,
      triageStatus: 'pending',
      hasFindings: false,
      startedAt: hoursAgo(hours),
    },
    thread: {
      id: `thread-${id}`,
      projectId: 'proj-1',
      title: TITLE,
      status: threadStatus,
      completedAt,
    },
  };
}

const ITEMS = [
  makeItem('a', 0.1, 'running', undefined, 'running'),
  makeItem('w', 1, 'running', undefined, 'waiting'),
  makeItem('b', 2),
  makeItem('c', 26, 'completed', hoursAgo(26)),
  makeItem('d', 50, 'failed'),
  makeItem('e', 74),
];

function makeThread(id: string, hours: number, overrides: Partial<Thread> = {}): Thread {
  return {
    id,
    projectId: 'proj-1',
    userId: 'user-1',
    title: TITLE,
    mode: 'local',
    status: 'completed',
    stage: 'review',
    provider: 'claude',
    permissionMode: 'autoEdit',
    model: 'sonnet',
    cost: 0,
    runtime: 'local',
    source: 'web',
    createdAt: hoursAgo(hours),
    updatedAt: hoursAgo(hours),
    ...overrides,
  };
}

/** Threads in the same states as the runs. */
const THREADS = [
  makeThread('t-a', 0.1, { status: 'running' }),
  makeThread('t-w', 1, { status: 'waiting' }),
  makeThread('t-b', 2),
  makeThread('t-c', 26, { completedAt: hoursAgo(26) }),
  makeThread('t-d', 50, { status: 'failed' }),
  makeThread('t-e', 74),
];

const noop = () => {};

const SEARCHED = ITEMS.map((item, i) =>
  i % 2 === 0
    ? item
    : { ...item, automation: { ...item.automation, id: 'auto-2', name: 'Outdated packages' } },
);

/** The inbox's runs beside the sidebar's thread rows: both have one look. */
function InboxBesideThreads() {
  const [open, setOpen] = useState('thread-b');
  const selection = useInboxSelection(ITEMS);
  return (
    <div className="bg-sidebar flex w-fit gap-6 p-3">
      <div className="flex w-72 flex-col" data-testid="story-inbox">
        <InboxRunList
          items={ITEMS}
          search=""
          hasFilters={false}
          selection={selection}
          activeThreadId={open}
          onOpen={({ run }) => setOpen(`thread-${run.id}`)}
        />
      </div>
      <div className="w-72 space-y-0.5" data-testid="story-threads">
        {THREADS.map((thread, i) => (
          <ThreadItem
            key={thread.id}
            thread={thread}
            projectPath=""
            isSelected={i === 2}
            compact="without-project"
            onSelect={noop}
            onArchive={noop}
            onPin={noop}
          />
        ))}
      </div>
    </div>
  );
}

/** The inbox's search button, over the list it filters. */
function SearchOverRuns() {
  const filters = useInboxFilters(SEARCHED);
  const selection = useInboxSelection(filters.filtered);
  return (
    <div className="bg-sidebar flex h-[36rem] w-80 flex-col gap-2">
      <div className="flex justify-end p-2">
        <InboxSearch filters={filters} />
      </div>
      <InboxRunList
        items={filters.filtered}
        search={filters.needle}
        hasFilters={filters.narrowed}
        selection={selection}
        onOpen={noop}
      />
    </div>
  );
}

const meta = {
  title: 'Automation Inbox/Run rows',
  component: InboxBesideThreads,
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
} satisfies Meta<typeof InboxBesideThreads>;

export default meta;
type Story = StoryObj<typeof meta>;

export const BesideThreadRows: Story = {};

const withIssues = (id: string, name: string, issues: AutomationRun['issues']): InboxItem => {
  const item = makeItem(id, 3);
  return {
    ...item,
    automation: { ...item.automation, name },
    run: { ...item.run, issues },
  };
};
const openedIssue = (
  number: number,
  state?: AutomationIssueFactoryRun['state'],
): AutomationRunIssue => ({
  number,
  url: `https://github.com/o/r/issues/${number}`,
  findings: 1,
  findingIds: [],
  factory: state ? { state, reason: null, delivery: false } : null,
});

const TAGGED = [
  makeItem('failed', 1, 'failed'),
  withIssues('working', 'Old duplicates', [
    openedIssue(871, 'working'),
    openedIssue(872, 'merged'),
    openedIssue(873, 'working'),
    openedIssue(874),
  ]),
  withIssues('person', 'Outdated packages', [openedIssue(880, 'waiting_human')]),
  withIssues('unsent', 'Dead code', [openedIssue(864), openedIssue(865)]),
  withIssues('merged', 'Factory runs that fail for one cause', [openedIssue(850, 'merged')]),
  makeItem('plain', 74),
];

function TaggedRuns() {
  return (
    <div className="bg-sidebar w-72 p-3">
      <InboxRunList
        items={TAGGED}
        search=""
        hasFilters={false}
        selection={useInboxSelection(TAGGED)}
        onOpen={noop}
      />
    </div>
  );
}

/** An error, and the issues a run opened with where they are in the factory. */
export const Tags: Story = { render: () => <TaggedRuns /> };

export const Search: Story = { render: () => <SearchOverRuns /> };

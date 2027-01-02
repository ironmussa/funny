import {
  AUTO_CONTINUE_MESSAGE_AUTHOR,
  AUTO_RESUME_MESSAGE_AUTHOR,
  type Job,
  type QueuedMessage,
  type ThreadEvent,
} from '@funny/shared';
import { CREW_AUTHOR, FACTORY_AUTHOR } from '@funny/shared/contracts/thread-messages';
import type { JsonObject } from '@funny/shared/json';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps, ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { expect, within } from 'storybook/test';

import '@/i18n/config';
import { CodeTourEventCard } from '@/components/code-tour/CodeTourEventCard';
import {
  FactoryThreadCards,
  seedFactoryCards,
} from '@/components/factory-board/FactoryCards.stories';
import { MarkdownImageCard } from '@/components/MarkdownImageCard';
import { PipelineProgressBanner } from '@/components/PipelineProgressBanner';
import { PromptQueue } from '@/components/prompt-input/QueueIndicator';
import { ToolCallCard } from '@/components/ToolCallCard';
import { ToolCallGroup } from '@/components/ToolCallGroup';
import { WorkflowApprovalCard } from '@/components/workflows/WorkflowApprovalCard';
import { WorktreeCreatedCard } from '@/components/worktree/WorktreeCreatedCard';
import { seedBackgroundActivity } from '@/data/background/testing';
import { buildPhoneRequest, seedPhoneRequest } from '@/data/phone-requests/testing';
import { buildSecretRequest, seedSecretRequest } from '@/data/secret-requests/testing';
import { buildSpawnRequest, seedSpawnRequest } from '@/data/spawn-requests/testing';
import { seedHeldThreadMessages } from '@/data/thread-messages/testing';
import { buildThread, seedThreadIndex } from '@/data/threads/testing';
import { buildWorkflowApproval } from '@/data/workflow-runs/testing';
import { usePipelineStore } from '@/stores/pipeline-store';
import { ThreadProvider } from '@/stores/thread-context';
import { useThreadStore } from '@/stores/thread-store';

import { AgentInterruptedCard, AgentResultCard, AgentStoppedCard } from './AgentStatusCards';
import { AgentWorkingIndicator } from './AgentWorkingIndicator';
import { ANSWER_THREADS, AllAnswerCards, seedAnswerCards } from './AnswerCards.stories';
import { AutomationFailedCard } from './AutomationFailedCard';
import { CardCases, CardGallery } from './CardGallery';
import { ChangedFilesSummary } from './ChangedFilesSummary';
import { ThreadCommandsDock } from './CommandWaiting';
import { CompactionEventCard } from './CompactionEventCard';
import { GitEventCard } from './GitEventCard';
import { HeldThreadMessages } from './HeldThreadMessages';
import { UserMessageRenderer } from './message-list-renderers';
import { MessageContent } from './MessageContent';
import { MissingWorktreeNotice } from './MissingWorktreeNotice';
import { PendingToolCallsContext } from './pending-tool-calls-context';
import { ReadOnlyThreadNotice } from './ReadOnlyThreadNotice';
import { SandboxErrorCard } from './SandboxErrorCard';
import { SandboxRecoveredCard } from './SandboxRecoveredCard';
import { ThreadRecapCardView } from './ThreadRecapCard';
import { UnseenDivider } from './UnseenDivider';
import {
  CodexSdkApprovalUnavailableCard,
  PermissionApprovalCard,
  PermissionContinuationLostCard,
  ProviderErrorCard,
  WaitingActions,
} from './WaitingCards';
import { WorkflowEventGroup } from './WorkflowEventGroup';

/**
 * Every card a thread can show, by where it comes from, to compare them and to
 * find one by its name. Each is the real component with example data. A new
 * card of the conversation gets its case here.
 */
const meta = {
  title: 'Thread/All cards',
  parameters: { layout: 'fullscreen' },
  beforeEach: () => {
    const restore = seedAnswerCards();
    seedFactoryCards();
    seedThreadCards();
    return restore;
  },
  decorators: [
    (Story) => (
      <MemoryRouter>
        <ThreadProvider threadId={THREAD}>
          <PendingToolCallsContext.Provider value={RUNNING}>
            <Story />
          </PendingToolCallsContext.Provider>
        </ThreadProvider>
      </MemoryRouter>
    ),
  ],
} satisfies Meta;

export default meta;

const THREAD = 'thread-1';
const AT = '2026-12-28T12:00:00.000Z';
const RUNNING: ReadonlySet<string> = new Set(['running-bash']);
const noop = () => {};

const mcpText = (text: string, isError = false) =>
  JSON.stringify({ content: [{ type: 'text', text }], isError });

const event = (type: ThreadEvent['type'], data: JsonObject): ThreadEvent => ({
  id: `event-${type}`,
  threadId: THREAD,
  type,
  data: JSON.stringify(data),
  createdAt: AT,
});

const JOB: Job = {
  id: 'job-1',
  threadId: THREAD,
  userId: 'u1',
  command: 'bun run build',
  cwd: '/repo/app',
  label: 'Build the client',
  pid: 4242,
  logPath: '',
  exitPath: '',
  status: 'running',
  exitCode: null,
  startedAt: AT,
  updatedAt: AT,
};

function seedThreadCards() {
  const sender = buildThread({ id: 'sender', title: 'Review the billing module' });
  // It replaces every thread: the answers' come along.
  seedThreadIndex({ threadsById: { ...ANSWER_THREADS, sender } });
  seedSecretRequest(buildSecretRequest({ id: 'secret', threadId: THREAD }));
  seedSecretRequest(
    buildSecretRequest({
      id: 'delete',
      threadId: THREAD,
      reason: 'You rotated the key; nothing uses this one',
      delivery: 'delete',
    }),
  );
  seedSecretRequest(
    buildSecretRequest({
      id: 'delete-shared',
      threadId: THREAD,
      reason: 'The Stripe account was closed',
      delivery: 'delete',
      shared: true,
    }),
  );
  seedSpawnRequest(buildSpawnRequest({ id: 'spawn', threadId: THREAD }));
  seedPhoneRequest(buildPhoneRequest({ id: 'phone', threadId: THREAD }));
  seedBackgroundActivity({ jobs: [JOB] });
  seedHeldThreadMessages(THREAD, [
    {
      id: 'm1',
      fromThreadId: 'sender',
      fromTitle: sender.title,
      toThreadId: THREAD,
      content: 'Please check that the invoice total includes the tax.',
      state: 'held',
      failure: null,
      createdAt: AT,
    },
  ]);
  useThreadStore.setState({
    setupProgressByThread: {
      preparing: [
        { id: 'fetch', label: 'Fetch master', status: 'completed' },
        { id: 'install', label: 'bun install', status: 'running' },
      ],
    },
  });
  usePipelineStore.setState({
    activeRuns: {
      [THREAD]: {
        id: 'pipeline-1',
        pipelineId: 'p',
        threadId: THREAD,
        status: 'running',
        currentStage: 'reviewer',
        iteration: 1,
        maxIterations: 3,
        createdAt: AT,
      },
    },
  });
}

/** A message as the conversation draws it: a card, or a divider when nobody wrote it. */
function Sent({ content, author }: { content: string; author?: string }) {
  return (
    <UserMessageRenderer
      item={{
        type: 'message',
        msg: { id: author ?? 'user', role: 'user', content, author, timestamp: AT },
      }}
      onOpenLightbox={noop}
      scrollToUserMessagePosition={noop}
    />
  );
}

const MESSAGES = {
  'Your message': <Sent content="Add a logout button to the user menu" />,
  'With files': (
    <Sent
      content={
        '<referenced-files>\n<file path="src/Sidebar.tsx" />\n</referenced-files>\n@src/Sidebar.tsx make it resizable'
      }
    />
  ),
  'From another thread': <Sent content="Please run the tests again" author="thread:sender" />,
  'From the factory': <Sent content="Run of #42 waits for you." author={FACTORY_AUTHOR} />,
  'From the crew': <Sent content="1 event(s) on the threads you started" author={CREW_AUTHOR} />,
  "Agent's answer": (
    <MessageContent
      content={'Done. The button is in `UserMenu.tsx`:\n\n```ts\nawait logout();\n```'}
    />
  ),
  Image: (
    <MarkdownImageCard
      src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='320' height='180'%3E%3Crect width='320' height='180' fill='gray'/%3E%3C/svg%3E"
      originalSrc="screenshot.svg"
      alt="Screenshot"
      onMediaError={() => false}
    />
  ),
  'Turn resumed after a restart': <Sent content="resume" author={AUTO_RESUME_MESSAGE_AUTHOR} />,
  'Turn went past its limit': <Sent content="continue" author={AUTO_CONTINUE_MESSAGE_AUTHOR} />,
  'New since you left': <UnseenDivider />,
} satisfies Record<string, ReactNode>;

type ToolProps = ComponentProps<typeof ToolCallCard>;

const tool = (name: string, input: JsonObject, over: Partial<ToolProps> = {}) => (
  <ToolCallCard name={name} input={input} timestamp={AT} {...over} />
);

const READS = ['src/a.ts', 'src/b.ts', 'src/c.ts'].map((path, index) => ({
  id: `read-${index}`,
  name: 'Read',
  input: { file_path: path },
  output: 'export {};',
}));

const TOOLS = {
  Bash: tool(
    'Bash',
    { command: 'git status', description: 'Show what changed' },
    { output: 'On branch master' },
  ),
  'Bash, running': tool('Bash', { command: 'bun test' }, { id: 'running-bash' }),
  'Command that ended': tool(
    'Command',
    { command: 'bun run build', label: 'Build the client', status: 'exited', exitCode: 0 },
    { output: 'built in 12s' },
  ),
  'Command that failed': tool(
    'Command',
    { command: 'bun run build', label: 'Build the client', status: 'exited', exitCode: 1 },
    { output: 'error: cannot resolve ./a' },
  ),
  Read: tool('Read', { file_path: 'src/logout.ts' }, { output: 'export const logout = 1;' }),
  Write: tool('Write', { file_path: 'src/logout.ts', content: 'export const logout = 1;\n' }),
  Edit: tool('Edit', {
    file_path: 'src/logout.ts',
    old_string: 'const logout = 1;',
    new_string: 'const logout = 2;',
  }),
  Grep: tool('Grep', { pattern: 'logout', path: 'src' }, { output: 'src/logout.ts' }),
  Thinking: tool('Think', { content: 'The session row stays after the cookie is cleared.' }),
  'Sub-agent': tool(
    'Task',
    {
      description: 'Find where sessions end',
      prompt: 'Search the server',
      subagent_type: 'Explore',
    },
    { output: 'In `auth/logout.ts`.', childToolCalls: READS },
  ),
  'To-do list': tool('TodoWrite', {
    todos: [
      { content: 'Add the button', status: 'completed' },
      { content: 'End the session', status: 'in_progress' },
      { content: 'Write the test', status: 'pending' },
    ],
  }),
  Plan: tool('Plan', { plan: '1. Add the button\n2. End the session' }),
  'Tool of an MCP server': tool(
    'mcp__linear__get_issue',
    { id: 'APP-12' },
    { output: mcpText('Logout keeps the session') },
  ),
  'Checks (tests, lint, types)': tool(
    'mcp__funny__funny_run_checks',
    { kind: 'test' },
    { output: mcpText('test PASSED (exit 0, 3.1s)\n$ bun test  (in /repo/app)\nTests: 12 passed') },
  ),
  'Group of calls': (
    <ToolCallGroup
      name="Read"
      calls={READS}
      renderCall={(call) => <ToolCallCard key={call.id} {...call} hideLabel inGroup />}
    />
  ),
  'Provider error': tool('ProviderError', { error: 'API Error: 529 Overloaded' }),
} satisfies Record<string, ReactNode>;

const QUESTION = {
  questions: [
    {
      question: 'Which database should we use?',
      header: 'Database',
      options: [
        { label: 'PostgreSQL', description: 'Relational' },
        { label: 'SQLite', description: 'File-based' },
      ],
      multiSelect: false,
    },
  ],
};

const ASKS = {
  Question: tool('AskUserQuestion', QUESTION, { onRespond: noop }),
  'Question, answered': tool('AskUserQuestion', QUESTION, { output: 'SQLite' }),
  'Plan to approve': tool(
    'ExitPlanMode',
    { plan: '1. Add the button\n2. End the session' },
    { onRespond: noop },
  ),
  'Tool permission': (
    <PermissionApprovalCard
      toolName="Bash"
      toolInput={JSON.stringify({ command: 'rm -rf dist' })}
      onApprove={noop}
      onAlwaysAllow={noop}
      onDeny={noop}
    />
  ),
  Secret: tool(
    'mcp__funny__funny_request_secret',
    {},
    { output: mcpText('secret_request: secret') },
  ),
  'Secret to delete': tool(
    'mcp__funny__funny_delete_secret',
    {},
    { output: mcpText('secret_request: delete') },
  ),
  'Shared secret to delete': tool(
    'mcp__funny__funny_delete_secret',
    {},
    { output: mcpText('secret_request: delete-shared') },
  ),
  'Thread on another runner': tool(
    'mcp__funny__funny_spawn_thread',
    {},
    { output: mcpText('thread_request: spawn') },
  ),
  Phone: tool(
    'mcp__funny_device__device_connect_phone',
    { reason: 'Test two fingers' },
    { output: mcpText('phone_request: phone') },
  ),
  "Workflow's approval": <WorkflowApprovalCard approval={buildWorkflowApproval()} runLink />,
  'Waiting for you': <WaitingActions onSend={noop} />,
  'Approval lost with the runner': <PermissionContinuationLostCard />,
  'Approval Codex cannot ask': <CodexSdkApprovalUnavailableCard />,
} satisfies Record<string, ReactNode>;

const EVENTS = {
  'Worktree being created': <WorktreeCreatedCard threadId="preparing" data={null} />,
  'Worktree created': (
    <WorktreeCreatedCard
      threadId={THREAD}
      data={{
        ok: true,
        branch: 'funny/logout',
        worktreePath: '/worktrees/logout',
        steps: [{ label: 'bun install', status: 'completed' }],
      }}
    />
  ),
  'Worktree failed': (
    <WorktreeCreatedCard
      threadId={THREAD}
      data={{
        ok: false,
        branch: 'funny/logout',
        steps: [{ label: 'bun install', status: 'failed', error: 'exit code 1' }],
      }}
    />
  ),
  'Agent moved to a worktree': tool(
    'mcp__funny__funny_move_to_worktree',
    {},
    {
      output: mcpText(
        'branch: funny/logout\nworktree: /worktrees/logout\nstep: completed bun install\ncarried: src/logout.ts',
      ),
    },
  ),
  Commit: <GitEventCard event={event('git:commit', { message: 'feat: logout button' })} />,
  Push: <GitEventCard event={event('git:push', { output: 'master -> master' })} />,
  Merge: (
    <GitEventCard
      event={event('git:merge', { sourceBranch: 'funny/logout', targetBranch: 'master' })}
    />
  ),
  'Pull request created': (
    <GitEventCard
      event={event('git:pr_created', {
        title: 'Logout button',
        url: 'https://github.com/acme/app/pull/12',
      })}
    />
  ),
  'Git workflow': (
    <WorkflowEventGroup
      events={[
        event('workflow:started', { action: 'commit-push', title: 'feat: logout button' }),
        event('workflow:hooks', { status: 'completed', hooks: [] }),
        event('git:commit', { message: 'feat: logout button' }),
        event('git:push', {}),
        event('workflow:completed', { status: 'completed' }),
      ]}
    />
  ),
  'Git workflow, failed': (
    <WorkflowEventGroup
      events={[
        event('workflow:started', { action: 'commit', title: 'feat: logout button' }),
        event('workflow:completed', { status: 'failed', error: 'The lint hook failed' }),
      ]}
    />
  ),
  'Files changed in the turn': (
    <ChangedFilesSummary
      threadId={THREAD}
      files={[
        { path: 'src/logout.ts', status: 'modified', staged: false, additions: 12, deletions: 3 },
      ]}
    />
  ),
  'Context compacted': (
    <CompactionEventCard event={{ preTokens: 368000, trigger: 'auto', timestamp: AT }} />
  ),
  'Code tour': (
    <CodeTourEventCard
      data={{
        codeTourId: 'tour-1',
        title: 'How logout works',
        version: 1,
        stepCount: 5,
        riskCount: 1,
        fileCount: 4,
      }}
    />
  ),
  'Sandbox failed': (
    <SandboxErrorCard
      event={event('sandbox:error', {
        phase: 'start',
        message: 'The machine did not answer.',
        hint: 'Send your message again.',
      })}
    />
  ),
  'Work recovered': (
    <SandboxRecoveredCard event={event('sandbox:recovered', { found: true, savedAt: AT })} />
  ),
  'Work not recovered': (
    <SandboxRecoveredCard event={event('sandbox:recovered', { found: false })} />
  ),
  'Automation failed': (
    <AutomationFailedCard
      event={event('automation:failed', { message: "The agent's answer is not valid JSON." })}
    />
  ),
} satisfies Record<string, ReactNode>;

const TURN = { cost: 0, duration: 104_000, startedAt: '2026-12-28T11:58:16.000Z', completedAt: AT };

const STATUS = {
  Working: <AgentWorkingIndicator />,
  Completed: <AgentResultCard status="completed" {...TURN} />,
  Failed: (
    <AgentResultCard
      status="failed"
      error="Process exited with code 1"
      onContinue={noop}
      {...TURN}
    />
  ),
  Stopped: <AgentStoppedCard onContinue={noop} startedAt={TURN.startedAt} completedAt={AT} />,
  Interrupted: (
    <AgentInterruptedCard onContinue={noop} startedAt={TURN.startedAt} completedAt={AT} />
  ),
  'Provider error, retry': <ProviderErrorCard onSend={noop} />,
} satisfies Record<string, ReactNode>;

const LOGOUT = buildThread({ id: 'logout', mode: 'worktree', branch: 'funny/logout' });

const queued = (id: string, over: Partial<QueuedMessage>): QueuedMessage => ({
  id,
  threadId: THREAD,
  content: '',
  sortOrder: 0,
  createdAt: AT,
  ...over,
});

const QUEUE = [
  queued('q1', { content: 'Then write a test for the logout button', imageCount: 1 }),
  queued('q2', {
    content: 'Please run the tests again',
    origin: 'thread',
    fromThreadId: 'sender',
    sortOrder: 1,
  }),
  queued('q3', { content: 'Run of #42 waits for you.', origin: 'factory', sortOrder: 2 }),
];

const QUEUE_CONTROLS = {
  edit: noop,
  remove: noop,
  reorder: noop,
  sendNow: noop,
  setPaused: noop,
  clear: noop,
};

const queue = (paused: boolean) => (
  <PromptQueue
    queuedCount={QUEUE.length}
    queuedMessages={QUEUE}
    queueLoading={false}
    queuePaused={paused}
    controls={QUEUE_CONTROLS}
  />
);

const DOCK = {
  'Messages in the queue': queue(false),
  'Queue paused': queue(true),
  'Recap of what you missed': (
    <ThreadRecapCardView
      view={{ state: 'ready', key: 'k', recap: 'Added the button. The session test still fails.' }}
      openKey={null}
    />
  ),
  'Command still running': <ThreadCommandsDock threadId={THREAD} />,
  'Message held from another thread': <HeldThreadMessages threadId={THREAD} />,
  'Pipeline in progress': <PipelineProgressBanner threadId={THREAD} />,
  'Read-only thread': <ReadOnlyThreadNotice thread={{ ...LOGOUT, readOnly: true }} />,
  'Worktree is gone': (
    <MissingWorktreeNotice
      thread={LOGOUT}
      state={{
        state: 'restorable',
        worktreePath: '/worktrees/logout',
        branch: 'funny/logout',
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
} satisfies Record<string, ReactNode>;

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="bg-background">
      <h2 className="text-foreground px-6 pt-6 text-sm font-medium">{title}</h2>
      <CardGallery>{children}</CardGallery>
    </section>
  );
}

const group = (title: string, cases: Record<string, ReactNode>): StoryObj => ({
  render: () => (
    <Group title={title}>
      <CardCases cases={cases} />
    </Group>
  ),
});

/** All of them on one page. */
export const Together: StoryObj = {
  render: () => (
    <>
      <Group title="Messages">
        <CardCases cases={MESSAGES} />
      </Group>
      <Group title="What the agent does">
        <CardCases cases={TOOLS} />
      </Group>
      <Group title="What it asks you">
        <CardCases cases={ASKS} />
      </Group>
      <Group title="Events">
        <CardCases cases={EVENTS} />
      </Group>
      <Group title="State of the turn">
        <CardCases cases={STATUS} />
      </Group>
      <Group title="Over the composer">
        <CardCases cases={DOCK} />
      </Group>
      <Group title="Factory">
        <FactoryThreadCards />
      </Group>
      <Group title="Answers of automations and factory agents">
        <AllAnswerCards />
      </Group>
    </>
  ),
  /** Every case draws something: a card that reads data shows nothing without it. */
  play: async ({ canvasElement }) => {
    const cards = await within(canvasElement).findAllByTestId('card-case');
    const empty = cards.filter((card) => card.childElementCount < 2);
    await expect(empty.map((card) => card.textContent)).toEqual([]);
    const titles = [...canvasElement.querySelectorAll('[data-slot="event-card-title"]')];
    const sizes = new Set(titles.map((title) => getComputedStyle(title).fontSize));
    await expect(sizes.size).toBe(1);
    // A waiting card takes the focus when it opens, which scrolls the page down to it.
    window.scrollTo(0, 0);
  },
};

export const Messages = group('Messages', MESSAGES);
export const Tools = group('What the agent does', TOOLS);
export const Asks = group('What it asks you', ASKS);
export const Events = group('Events', EVENTS);
export const TurnState = group('State of the turn', STATUS);
export const OverTheComposer = group('Over the composer', DOCK);

import type { ThreadEvent } from '@funny/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';

import '@/i18n/config';
import { AskQuestionCard } from '@/components/tool-cards/AskQuestionCard';
import { ExitPlanModeCard } from '@/components/tool-cards/ExitPlanModeCard';
import { WorktreeCreatedCard } from '@/components/worktree/WorktreeCreatedCard';
import { ThreadProvider } from '@/stores/thread-context';

import { AgentInterruptedCard, AgentResultCard } from './AgentStatusCards';
import { AutomationFailedCard } from './AutomationFailedCard';
import { ChangedFilesSummary } from './ChangedFilesSummary';
import { CompactionEventCard } from './CompactionEventCard';
import { EventCard } from './EventCard';
import { GitEventCard } from './GitEventCard';
import { WaitingActions } from './WaitingCards';

const meta = {
  title: 'Thread/EventCard',
  component: EventCard,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <ThreadProvider threadId={null}>
        <Story />
      </ThreadProvider>
    ),
  ],
} satisfies Meta<typeof EventCard>;

export default meta;
type Story = StoryObj<typeof meta>;

const NOW = '2026-12-24T12:00:00.000Z';

const COMMIT: ThreadEvent = {
  id: 'event-1',
  threadId: 'thread-1',
  type: 'git:commit',
  data: JSON.stringify({ message: 'feat: one frame for event cards' }),
  createdAt: NOW,
};

const AUTOMATION_FAILED: ThreadEvent = {
  id: 'event-2',
  threadId: 'thread-1',
  type: 'automation:failed',
  data: JSON.stringify({
    message:
      "No issue was opened: the agent's answer is not valid (the json block is not valid JSON).",
  }),
  createdAt: NOW,
};

/** The conversation's event cards together, to compare their frame, height and text. */
export const Together: Story = {
  render: () => (
    <div className="flex w-[640px] flex-col gap-3">
      <CompactionEventCard event={{ preTokens: 368000, trigger: 'auto', timestamp: NOW }} />
      <ChangedFilesSummary
        threadId="thread-1"
        files={[
          { path: 'src/a.ts', status: 'modified', staged: false, additions: 12, deletions: 3 },
        ]}
      />
      <GitEventCard event={COMMIT} />
      <AutomationFailedCard event={AUTOMATION_FAILED} />
      <AgentResultCard status="failed" cost={0} duration={61000} completedAt={NOW} />
      <AgentInterruptedCard />
      <WaitingActions onSend={() => {}} />
    </div>
  ),
};

/** The cards with a title bar over a body: what the agent asks, and a worktree's setup. */
export const WithBody: Story = {
  render: () => (
    <div className="flex w-[640px] flex-col gap-3">
      <AskQuestionCard
        parsed={{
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
        }}
        onRespond={() => {}}
      />
      <ExitPlanModeCard plan={'1. Add the frame\n2. Update the tests'} onRespond={() => {}} />
      <WorktreeCreatedCard
        threadId="thread-1"
        data={{
          ok: true,
          branch: 'funny/cards',
          worktreePath: '/home/user/worktrees/cards',
          steps: [{ label: 'bun install', status: 'completed' }],
        }}
      />
    </div>
  ),
};

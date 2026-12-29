/**
 * The card of a thread created in a worktree, in its conversation: the same
 * look as the `funny_move_to_worktree` card. Two milestones:
 *
 * 1. Create the worktree: its setup steps live (the runner's `worktree:setup`
 *    events, kept per thread in `setupProgressByThread`) while the thread is
 *    `setting_up`; then the steps, path and error stored in the thread's
 *    `worktree:created` event, so the card stays after the setup and across
 *    reloads.
 * 2. Run the thread in it: done with the worktree, with its branch.
 *
 * A sandbox thread has no worktree: while it is `setting_up` the live card
 * shows its sandbox's steps instead.
 */
import type { Thread, ThreadEvent, WorktreeCreatedEventData } from '@funny/shared';
import { parseWorktreeCreatedEventData } from '@funny/shared/contracts/worktree-created';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { BranchBadge } from '@/components/BranchBadge';
import type { GitProgressStep } from '@/components/GitProgressModal';
import { WithTooltip } from '@/components/ui/tooltip';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import { useSandboxSetupSteps } from '@/hooks/use-sandbox-setup-steps';
import { useThreadById } from '@/lib/thread-selectors';
import { timeAgo } from '@/lib/thread-utils';
import { runsInSandbox } from '@/lib/thread-variant';
import { useThreadStore } from '@/stores/thread-store';

import { SetupSteps } from './SetupSteps';
import { Milestone, WorktreeCardFrame } from './WorktreeCard';

const NO_STEPS: GitProgressStep[] = [];

type StepStatus = GitProgressStep['status'];

const WORKTREE_CREATED_EVENT = 'worktree:created';

/**
 * The id of the card shown while the worktree is being prepared, before its
 * `worktree:created` event exists. It sorts after every stored item: nothing
 * else happens in the thread until its worktree is ready.
 */
export const LIVE_WORKTREE_EVENT_ID = 'worktree-created-live';
const LIVE_EVENT_TIME = '9999-12-31T23:59:59.999Z';

/** The stored payload of a `worktree:created` event, or null for the live card. */
export function readWorktreeCreated(event: ThreadEvent): WorktreeCreatedEventData | null {
  if (event.id === LIVE_WORKTREE_EVENT_ID) return null;
  return parseWorktreeCreatedEventData(event.data);
}

/**
 * The thread's events with the live worktree card added while the thread
 * prepares its worktree and has no `worktree:created` event yet. Returns the
 * same array when nothing is added, so memoized lists keep their reference.
 */
export function withLiveWorktreeCard(
  events: ThreadEvent[] | undefined,
  threadId: string,
  status: string | undefined,
): ThreadEvent[] | undefined {
  if (status !== 'setting_up') return events;
  if (events?.some((event) => event.type === WORKTREE_CREATED_EVENT)) return events;
  const live: ThreadEvent = {
    id: LIVE_WORKTREE_EVENT_ID,
    threadId,
    type: WORKTREE_CREATED_EVENT,
    data: '{}',
    createdAt: LIVE_EVENT_TIME,
  };
  return [...(events ?? []), live];
}

/** The thread's events, with the live worktree card while the thread prepares its worktree. */
export function useEventsWithLiveWorktreeCard(
  events: ThreadEvent[] | undefined,
  threadId: string | undefined,
  status: string | undefined,
): ThreadEvent[] | undefined {
  return useMemo(
    () => (threadId ? withLiveWorktreeCard(events, threadId, status) : events),
    [events, threadId, status],
  );
}

interface MilestoneStates {
  create: StepStatus;
  run: StepStatus;
}

/** Where each milestone stands: from the stored event, else the live steps. Pure, for tests. */
export function worktreeCreatedStates(
  data: WorktreeCreatedEventData | null,
  live: GitProgressStep[],
): MilestoneStates {
  if (data?.ok) return { create: 'completed', run: 'completed' };
  if (data) return { create: 'failed', run: 'pending' };
  if (live.some((step) => step.status === 'failed')) return { create: 'failed', run: 'pending' };
  return { create: 'running', run: 'pending' };
}

function cardTitle(t: (key: string, fallback: string) => string, states: MilestoneStates) {
  if (states.run === 'completed') {
    return t('thread.worktreeSetup.created', 'Thread created in a worktree');
  }
  if (states.create === 'failed') {
    return t('thread.worktreeSetup.failed', 'Could not create the worktree');
  }
  return t('thread.worktreeSetup.creating', 'Creating the worktree…');
}

function storedSteps(data: WorktreeCreatedEventData): GitProgressStep[] {
  return data.steps.map((step, index) => ({ id: `${index}`, ...step }));
}

export function WorktreeCreatedCard({
  threadId,
  data,
  displayTime,
}: {
  threadId: string;
  /** The stored event's payload; null while the worktree is being prepared. */
  data: WorktreeCreatedEventData | null;
  displayTime?: string | null;
}) {
  const { t } = useTranslation();
  const live = useThreadStore((s) =>
    data ? NO_STEPS : (s.setupProgressByThread[threadId] ?? NO_STEPS),
  );
  const states = worktreeCreatedStates(data, live);
  const steps = data ? storedSteps(data) : live;
  const failedStepError = steps.some((step) => step.status === 'failed' && step.error);

  return (
    <WorktreeCardFrame
      title={cardTitle(t, states)}
      failed={states.create === 'failed'}
      displayTime={displayTime}
      testId="worktree-created-card"
    >
      <Milestone
        status={states.create}
        title={
          states.create === 'completed'
            ? t('tools.worktreeMove.created', 'Worktree created')
            : t('tools.worktreeMove.creating', 'Create the worktree')
        }
        testId="worktree-created-create"
      >
        {data?.worktreePath && (
          <WithTooltip label={data.worktreePath} variant="mono">
            <span
              className="text-muted-foreground block truncate font-mono text-xs"
              data-testid="worktree-created-path"
            >
              {data.worktreePath}
            </span>
          </WithTooltip>
        )}
        <SetupSteps steps={steps} testId="worktree-created-steps" />
        {data?.error && !failedStepError && (
          <p
            className="text-status-error mt-1 text-xs whitespace-pre-wrap"
            data-testid="worktree-created-error"
          >
            {data.error}
          </p>
        )}
      </Milestone>
      <Milestone
        status={states.run}
        title={
          states.run === 'completed'
            ? t('thread.worktreeSetup.runsIn', 'Thread runs in the worktree')
            : t('thread.worktreeSetup.runIn', 'Run the thread in the worktree')
        }
        testId="worktree-created-run"
      >
        {data?.ok && (
          <div className="mt-0.5">
            <BranchBadge branch={data.branch} size="xs" />
          </div>
        )}
      </Milestone>
    </WorktreeCardFrame>
  );
}

function SandboxSetupCard({ thread }: { thread: Pick<Thread, 'id' | 'runtime' | 'status'> }) {
  const { t } = useTranslation();
  const steps = useSandboxSetupSteps(thread) ?? NO_STEPS;
  return (
    <WorktreeCardFrame
      title={t('thread.sandboxSetup.preparing', 'Preparing the sandbox…')}
      failed={steps.some((step) => step.status === 'failed')}
      testId="sandbox-setup-card"
    >
      <li>
        <SetupSteps steps={steps} testId="sandbox-setup-steps" />
      </li>
    </WorktreeCardFrame>
  );
}

/** A `worktree:created` event of the timeline (or the live card while it is prepared). */
export function WorktreeCreatedEventCard({ event }: { event: ThreadEvent }) {
  const { t } = useTranslation();
  const now = useMinuteTick();
  const data = readWorktreeCreated(event);
  const thread = useThreadById(event.threadId);
  if (!data && thread && runsInSandbox(thread)) return <SandboxSetupCard thread={thread} />;
  return (
    <WorktreeCreatedCard
      threadId={event.threadId}
      data={data}
      displayTime={data ? timeAgo(event.createdAt, t, now) : null}
    />
  );
}

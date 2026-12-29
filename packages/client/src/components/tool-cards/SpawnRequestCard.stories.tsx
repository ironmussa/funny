import type { Meta, StoryObj } from '@storybook/react-vite';

import '@/i18n/config';
import { buildSpawnRequest, seedSpawnRequest } from '@/data/spawn-requests/testing';
import type { SpawnRequestView } from '@/lib/api/spawn-requests';
import { ThreadProvider } from '@/stores/thread-context';

import { SpawnRequestCard } from './SpawnRequestCard';

function show(overrides: Partial<SpawnRequestView>): StoryObj {
  return {
    render: () => {
      const view = buildSpawnRequest(overrides);
      seedSpawnRequest(view);
      return (
        <ThreadProvider threadId={view.threadId}>
          <div className="max-w-xl">
            <SpawnRequestCard requestId={view.id} />
          </div>
        </ThreadProvider>
      );
    },
  };
}

export default { title: 'Tool cards/SpawnRequestCard' } satisfies Meta;

/** The owner reads the prompt and approves or declines. */
export const Waiting = show({ id: 'story-waiting' });

/** Someone the thread is shared with sees it, without the runner or the buttons. */
export const WaitingForOwner = show({ id: 'story-other', canAnswer: false, runnerName: null });

/** Approved: the new thread is one click away. */
export const Started = show({
  id: 'story-started',
  state: 'started',
  canAnswer: false,
  startedThreadId: 'child-1',
});

export const Declined = show({ id: 'story-declined', state: 'declined', canAnswer: false });

// The error of a failed run can quote what the agent's process printed on
// stderr (#885), which can hold a project secret: a steer sharee reads it too.

import { afterEach, describe, expect, mock, test, vi } from 'bun:test';

import { createSecretRedactor } from '@funny/shared/project-secrets';
import { waitFor } from '@funny/test-kit';

import { AgentEventRouter } from '../../services/agent-event-router.js';
import { AgentStateTracker } from '../../services/agent-state.js';
import { createMessageHandler, createOrchestrator } from '../helpers/builders-handlers.js';
import {
  buildThreadRecord,
  createThreadManagerFake,
  createWsBrokerFake,
} from '../helpers/builders.js';

mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({
    projects: { getProject: vi.fn(async () => ({ id: 'p-1', path: '/tmp/proj' })) },
  }),
}));

const SECRET = 'sk-live-0123456789';
let router: AgentEventRouter | undefined;

afterEach(() => router?.destroy());

describe("a failed run's error", () => {
  test('has no project secret the agent was started with', async () => {
    const state = new AgentStateTracker();
    state.secretRedactors.set('t-1', createSecretRedactor([{ name: 'STRIPE_KEY', value: SECRET }]));
    const orchestrator = createOrchestrator();
    const wsBroker = createWsBrokerFake();
    router = new AgentEventRouter(
      orchestrator,
      state,
      createMessageHandler(state),
      createThreadManagerFake({
        getThread: vi.fn(async () =>
          buildThreadRecord({ id: 't-1', projectId: 'p-1', userId: 'u-1', status: 'running' }),
        ),
      }),
      wsBroker,
    );
    const errors = () =>
      wsBroker.emitToUser.mock.calls
        .map(([, event]) => event)
        .filter((event) => event.type === 'agent:error');

    orchestrator.emit('agent:error', 't-1', new Error(`exited with code 1: bad key ${SECRET}`));

    await waitFor(() => expect(errors()).toHaveLength(1));
    expect(errors()[0].data).toMatchObject({
      error: 'exited with code 1: bad key [secret:STRIPE_KEY]',
    });
  });
});

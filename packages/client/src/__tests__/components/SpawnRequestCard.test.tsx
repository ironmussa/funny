/**
 * The card of a thread an agent asked to start on another runner (openspec
 * spawn-thread-on-another-runner): the owner sees the whole prompt and
 * answers; anyone else sees it with no buttons.
 */
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { SpawnRequestView } from '@funny/shared/contracts/spawn-requests';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';
import { MemoryRouter } from 'react-router-dom';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

const api = (() => ({ get: vi.fn(), approve: vi.fn(), decline: vi.fn() }))();
mock.module('@/lib/api/spawn-requests', () => ({ spawnRequestsApi: api }));

import { dispatchToolCard } from '@/components/tool-cards/dispatch';
import { buildSpawnRequest } from '@/data/spawn-requests/testing';
import { ThreadProvider } from '@/stores/thread-context';

/** What the tool prints: an old runner marks the same text as an error. */
const output = (isError: boolean) =>
  JSON.stringify({
    content: [{ type: 'text', text: 'Nothing has started yet.\nthread_request: spawn-1\nEnd.' }],
    isError,
  });

function show(view: SpawnRequestView, isError = false) {
  api.get.mockImplementation(() => okAsync(view));
  render(
    <MemoryRouter>
      <ThreadProvider threadId={view.threadId}>
        {dispatchToolCard({
          name: 'mcp__funny__funny_spawn_thread',
          parsed: { title: 'x', prompt: 'what the call said' },
          output: output(isError),
          displayTime: null,
          renderToolCall: () => null,
        })}
      </ThreadProvider>
    </MemoryRouter>,
  );
}

describe('SpawnRequestCard', () => {
  beforeEach(() => {
    installTestDataLayer();
    for (const fn of Object.values(api)) fn.mockReset();
  });
  afterEach(() => resetTestDataLayer());

  test('shows the stored prompt and approves it', async () => {
    const view = buildSpawnRequest({ prompt: 'the stored prompt' });
    show(view);
    expect((await screen.findByTestId('spawn-request-prompt-spawn-1')).textContent).toBe(
      'the stored prompt',
    );
    api.approve.mockImplementation(() =>
      okAsync({ ...view, state: 'started', startedThreadId: 'child-1', canAnswer: false }),
    );
    fireEvent.click(screen.getByTestId('spawn-request-approve-spawn-1'));
    await screen.findByTestId('mcp-tool-card-open-spawned-thread-child-1');
    expect(api.approve).toHaveBeenCalledWith('thread-1', 'spawn-1');
    expect(screen.queryByTestId('spawn-request-approve-spawn-1')).toBeNull();
  });

  test('declines', async () => {
    const view = buildSpawnRequest();
    show(view);
    api.decline.mockImplementation(() => okAsync({ ...view, state: 'declined', canAnswer: false }));
    fireEvent.click(await screen.findByTestId('spawn-request-decline-spawn-1'));
    await waitFor(() =>
      expect(screen.getByTestId('spawn-request-card-spawn-1').dataset.state).toBe('declined'),
    );
    expect(api.approve).not.toHaveBeenCalled();
  });

  test('a viewer who is not the owner gets no buttons', async () => {
    show(buildSpawnRequest({ canAnswer: false }));
    await screen.findByTestId('spawn-request-prompt-spawn-1');
    expect(screen.queryByTestId('spawn-request-approve-spawn-1')).toBeNull();
  });

  test('the answer of a runner from before the change still shows the card', async () => {
    show(buildSpawnRequest(), true);
    expect(await screen.findByTestId('spawn-request-approve-spawn-1')).toBeTruthy();
  });
});

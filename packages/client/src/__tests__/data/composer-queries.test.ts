// Regression: every composer fetched its own workflows, skills and branches
// when it mounted (20 requests each on one load, for 2 projects).
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { okAsync } from 'neverthrow';

import { fetchComposerResources } from '@/data/skills/queries';
import { seedProjectThreads, buildThread } from '@/data/threads/testing';
import { fetchProjectWorkflows, invalidateProjectWorkflows } from '@/data/workflows/queries';
import { setThreadContextSource } from '@/lib/api/_core';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

const api = (() => ({ listWorkflows: vi.fn(), listAgentResources: vi.fn() }))();
mock.module('@/lib/api', () => ({ api }));

beforeEach(() => {
  vi.clearAllMocks();
  installTestDataLayer();
  api.listWorkflows.mockImplementation(() => okAsync({ workflows: [{ name: 'ship' }] }));
  api.listAgentResources.mockImplementation(() => okAsync({ resources: [] }));
});
afterEach(() => {
  setThreadContextSource(() => null);
  resetTestDataLayer();
});

describe('fetchProjectWorkflows', () => {
  test('readers of one project share a request, and a fresh list is not asked for again', async () => {
    const [a, b] = await Promise.all([fetchProjectWorkflows('p1'), fetchProjectWorkflows('p1')]);
    await fetchProjectWorkflows('p1');

    expect(a).toEqual(b);
    expect(api.listWorkflows).toHaveBeenCalledTimes(1);

    await fetchProjectWorkflows('p2');
    expect(api.listWorkflows).toHaveBeenCalledTimes(2);
  });

  test('a saved workflow makes the next reader fetch again', async () => {
    await fetchProjectWorkflows('p1');
    invalidateProjectWorkflows('p1');
    await fetchProjectWorkflows('p1');

    expect(api.listWorkflows).toHaveBeenCalledTimes(2);
  });
});

describe('fetchComposerResources', () => {
  const request = { projectId: 'p1', provider: 'claude', model: 'opus' };

  test('threads on the host share one entry; a sandbox thread keeps its own', async () => {
    seedProjectThreads({
      p1: [
        buildThread({ id: 'local-a', projectId: 'p1' }),
        buildThread({ id: 'local-b', projectId: 'p1' }),
        buildThread({ id: 'boxed', projectId: 'p1', runtime: 'sandbox' }),
      ],
    });

    setThreadContextSource(() => 'local-a');
    await fetchComposerResources(request);
    setThreadContextSource(() => 'local-b');
    await fetchComposerResources(request);
    expect(api.listAgentResources).toHaveBeenCalledTimes(1);

    // Its skills come from its sandbox, never the local checkout.
    setThreadContextSource(() => 'boxed');
    await fetchComposerResources(request);
    expect(api.listAgentResources).toHaveBeenCalledTimes(2);
  });

  test('another provider or model is another list', async () => {
    await fetchComposerResources(request);
    await fetchComposerResources({ ...request, model: 'sonnet' });

    expect(api.listAgentResources).toHaveBeenCalledTimes(2);
  });
});

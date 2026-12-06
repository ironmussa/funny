import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { act, renderHook, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import { useSlashSkills } from '@/hooks/use-slash-skills';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

const { listAgentResourcesMock } = (() => ({
  listAgentResourcesMock: vi.fn(),
}))();

mock.module('@/lib/api', () => ({
  api: { listAgentResources: listAgentResourcesMock },
}));

// Each model returns a distinct skill so we can assert the right one surfaced.
function resourcesForModel(model?: string) {
  const name = model === 'claude' ? 'query-logs' : 'other-skill';
  return okAsync({
    resources: [{ kind: 'skill' as const, name, description: '', scope: 'global' as const }],
  });
}

describe('useSlashSkills', () => {
  beforeEach(() => {
    listAgentResourcesMock.mockReset();
    listAgentResourcesMock.mockImplementation((opts: { model?: string }) =>
      resourcesForModel(opts.model),
    );
    // The request is a shared data-layer query: each test starts without one.
    installTestDataLayer();
  });
  afterEach(() => resetTestDataLayer());

  // Regression: each composer fetched its own copy, so a grid of six threads of
  // one project asked six times for the same list.
  test('surfaces asking for the same project, provider and model share one request', async () => {
    const options = { projectId: 'p1', provider: 'codex', model: 'gpt', mode: 'eager' as const };
    const first = renderHook(() => useSlashSkills(options));
    const second = renderHook(() => useSlashSkills(options));

    await waitFor(() => expect(first.result.current.slashSkills).toHaveLength(1));
    await waitFor(() => expect(second.result.current.slashSkills).toHaveLength(1));
    // A composer mounted later, while the list is fresh, asks for nothing.
    const third = renderHook(() => useSlashSkills(options));
    await waitFor(() => expect(third.result.current.slashSkills).toHaveLength(1));

    expect(listAgentResourcesMock).toHaveBeenCalledTimes(1);
  });

  test('eager mode loads on mount', async () => {
    const { result } = renderHook(() =>
      useSlashSkills({ provider: 'codex', model: 'gpt', mode: 'eager' }),
    );

    await waitFor(() => expect(result.current.slashSkills).toHaveLength(1));
    expect(result.current.slashSkills[0]?.name).toBe('other-skill');
    expect(listAgentResourcesMock).toHaveBeenCalledTimes(1);
  });

  test('switching model re-fetches and replaces the cached list (regression)', async () => {
    const { result, rerender } = renderHook(
      ({ model }: { model: string }) => useSlashSkills({ provider: 'codex', model, mode: 'eager' }),
      { initialProps: { model: 'gpt' } },
    );

    await waitFor(() => expect(result.current.slashSkills[0]?.name).toBe('other-skill'));

    // Switch to a model whose resolver DOES include query-logs.
    rerender({ model: 'claude' });

    await waitFor(() => expect(result.current.slashSkills[0]?.name).toBe('query-logs'));
    expect(listAgentResourcesMock).toHaveBeenCalledTimes(2);
  });

  test('lazy mode does not fetch until ensureSlashSkills is called', async () => {
    const { result } = renderHook(() =>
      useSlashSkills({ provider: 'codex', model: 'gpt', mode: 'lazy' }),
    );

    // No eager fetch.
    expect(listAgentResourcesMock).not.toHaveBeenCalled();
    expect(result.current.slashSkills).toHaveLength(0);

    await act(async () => {
      await result.current.ensureSlashSkills();
    });

    await waitFor(() => expect(result.current.slashSkills).toHaveLength(1));
    expect(listAgentResourcesMock).toHaveBeenCalledTimes(1);
  });
});

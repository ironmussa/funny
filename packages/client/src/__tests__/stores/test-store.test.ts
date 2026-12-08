import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { errAsync, okAsync } from 'neverthrow';

const api = (() => ({
  listTestFiles: vi.fn(),
  discoverTestSpecs: vi.fn(),
  runTest: vi.fn(),
  stopTest: vi.fn(),
}))();
mock.module('@/lib/api/tests', () => ({ testsApi: api }));

const { MAX_RUN_ENTRIES, useTestStore } = await import('@/stores/test-store');

const initial = useTestStore.getState();

beforeEach(() => {
  vi.clearAllMocks();
  useTestStore.getState().reset();
});

describe('test store', () => {
  test('reset restores every field of the initial state', () => {
    useTestStore.setState({
      files: [{ path: 'a.spec.ts' } as never],
      isRunning: true,
      activeFile: 'a.spec.ts',
      hoveredActionIndex: 3,
      selectedProjects: ['chromium'],
    });
    useTestStore.getState().reset();
    const state = useTestStore.getState();
    for (const [key, value] of Object.entries(initial)) {
      if (typeof value === 'function') continue;
      expect(state[key as keyof typeof state]).toEqual(value);
    }
  });

  test('startRun clears the previous run and records the run id', async () => {
    api.runTest.mockReturnValue(okAsync({ runId: 'r1' }));
    useTestStore.setState({ outputLines: [{ line: 'x', stream: 'stdout', timestamp: 1 }] });
    await useTestStore.getState().startRun('p1', 'a.spec.ts');
    const state = useTestStore.getState();
    expect(state.outputLines).toEqual([]);
    expect(state.isRunning).toBe(true);
    expect(state.activeFile).toBe('a.spec.ts');
    expect(state.fileStatuses['a.spec.ts']).toBe('running');
    expect(state.activeRunId).toBe('r1');
  });

  test('a spec run that fails to start marks the file failed', async () => {
    api.runTest.mockReturnValue(errAsync({ type: 'INTERNAL', message: 'boom' }));
    await useTestStore.getState().startSpecRun('p1', 'a.spec.ts', 12, 'firefox');
    expect(api.runTest).toHaveBeenCalledWith('p1', 'a.spec.ts', 12, ['firefox']);
    const state = useTestStore.getState();
    expect(state.isRunning).toBe(false);
    expect(state.activeFile).toBeNull();
    expect(state.fileStatuses['a.spec.ts']).toBe('failed');
  });

  test('a network response merges only the fields it carries', () => {
    const { handleTestNetwork } = useTestStore.getState();
    handleTestNetwork({
      phase: 'request',
      entry: { id: 'n1', url: 'https://x', method: 'GET', startTime: 100 },
    } as never);
    handleTestNetwork({
      phase: 'response',
      entry: { id: 'n1', status: 200, url: '', endTime: 150 },
    } as never);
    const [entry] = useTestStore.getState().networkEntries;
    expect(entry).toMatchObject({ id: 'n1', url: 'https://x', method: 'GET', status: 200 });
    expect(entry.duration).toBe(50);
  });

  // Regression: a run's streams grew for as long as the run lasted.
  test('a run keeps at most MAX_RUN_ENTRIES output lines, the newest', () => {
    const { handleTestOutput } = useTestStore.getState();
    for (let i = 0; i < MAX_RUN_ENTRIES + 10; i++) {
      handleTestOutput({ line: `l${i}`, stream: 'stdout' } as never);
    }
    const lines = useTestStore.getState().outputLines;
    expect(lines).toHaveLength(MAX_RUN_ENTRIES);
    expect(lines[0].line).toBe('l10');
    expect(lines.at(-1)?.line).toBe(`l${MAX_RUN_ENTRIES + 9}`);
  });

  test('a selected action keeps pointing at it when older actions are dropped', () => {
    const actions = Array.from({ length: MAX_RUN_ENTRIES }, (_, i) => ({ id: `a${i}` }));
    useTestStore.setState({ actions: actions as never, selectedActionIndex: 3 });
    useTestStore.getState().handleTestAction({ id: 'new' } as never);
    const state = useTestStore.getState();
    expect(state.actions).toHaveLength(MAX_RUN_ENTRIES);
    expect(state.actions[state.selectedActionIndex].id).toBe('a3');
  });

  test('the scrubber frames stay after the run until the pane clears them', () => {
    const store = useTestStore.getState();
    store.addFrameToHistory('frame', 1);
    store.handleTestStatus({ file: 'a.spec.ts', status: 'passed' } as never);
    expect(useTestStore.getState().frameHistory).toHaveLength(1);
    useTestStore.getState().clearFrameHistory();
    expect(useTestStore.getState().frameHistory).toEqual([]);
  });
});

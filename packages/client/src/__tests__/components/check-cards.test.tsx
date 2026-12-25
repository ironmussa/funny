import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { checkInputKey } from '@funny/shared/checks';
import type { JsonObject } from '@funny/shared/json';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { ok, err } from 'neverthrow';

import { CheckRunCard } from '@/components/tool-cards/check-cards';
import { useCheckRunsStore } from '@/stores/check-runs-store';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';
import { flushAsyncUpdates, renderWithProviders } from '../helpers/render';

const apiMock = (() => ({ readFile: vi.fn() }))();
// The progress file is read through the data layer, which calls the system API.
mock.module('@/lib/api/system', () => ({ systemApi: apiMock }));

// Imported after the Vite `?url` plugin is registered (dispatch reaches
// use-dictation's `pcm-worklet.js?url`).
const { dispatchToolCard } = await import('@/components/tool-cards/dispatch');

const THREAD = 'thread-1';
const PATH = '/tmp/funny-u1/checks/run1.json';

const testRun = (status: 'running' | 'failed') =>
  JSON.stringify({
    version: 1,
    status,
    startedAt: 1_000,
    updatedAt: 2_000,
    suites: [
      {
        name: 'vitest',
        status,
        related: false,
        passed: 4,
        failed: 1,
        skipped: 0,
        running: [],
        slow: [],
        failures: [{ name: 'a > breaks', file: 'src/a.test.ts', line: 9 }],
      },
    ],
  });

/** The MCP envelope a finished call's output is stored as. */
const envelope = (text: string) => JSON.stringify({ content: [{ type: 'text', text }] });

/** A call without its result is still running unless `running` says otherwise. */
const renderRun = (
  parsed: JsonObject,
  output?: string,
  { running = output === undefined, timestamp }: { running?: boolean; timestamp?: string } = {},
) =>
  renderWithProviders(
    <CheckRunCard
      parsed={parsed}
      output={output}
      running={running}
      timestamp={timestamp}
      displayTime={null}
    />,
    { threadId: THREAD },
  );

beforeEach(() => {
  apiMock.readFile.mockReset();
  useCheckRunsStore.setState({ byThread: {} });
  // A finished run's file is kept for the session: each test starts without it.
  installTestDataLayer();
});
afterEach(() => resetTestDataLayer());

/** A finished run is one line until it is opened. */
const open = () => fireEvent.click(screen.getByTestId('check-run-toggle'));

describe('CheckRunCard', () => {
  // Regression: the header only toggled the raw result text, under a command
  // and a widget that were always shown, so the card never closed.
  test('a finished run opens to its widget, without the raw text, and closes', async () => {
    apiMock.readFile.mockResolvedValue(ok({ content: testRun('failed') }));
    renderRun(
      { kind: 'test' },
      envelope(`test FAILED (exit 1, 2.0s)\n$ bun test  (in /repo)\nprogressPath: ${PATH}`),
    );
    const toggle = screen.getByTestId('check-run-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('check-run-problem')).toBeTruthy();
    expect(screen.queryByTestId('check-run-command')).toBeNull();
    expect(apiMock.readFile).not.toHaveBeenCalled();

    open();
    expect(await screen.findByTestId('test-progress')).toBeTruthy();
    expect(screen.getByTestId('check-run-card').textContent).not.toContain('progressPath');

    open();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('test-progress')).toBeNull();
    expect(screen.queryByTestId('check-run-command')).toBeNull();
  });

  test('a run that passed shows no problem badge', () => {
    renderRun({ kind: 'lint' }, envelope(`lint PASSED (exit 0, 1.0s)\nprogressPath: ${PATH}`));
    expect(screen.queryByTestId('check-run-problem')).toBeNull();
  });

  test('a running call follows the file the runner announced for its input', async () => {
    apiMock.readFile.mockResolvedValue(ok({ content: testRun('running') }));
    useCheckRunsStore.getState().record(THREAD, {
      runId: 'run1',
      kind: 'test',
      path: PATH,
      inputKey: checkInputKey({ kind: 'test' }),
      startedAt: 1_000,
    });
    renderRun({ kind: 'test' });
    await waitFor(() => expect(apiMock.readFile).toHaveBeenCalledWith(PATH));
    expect(await screen.findByTestId('test-progress')).toBeTruthy();
  });

  // Regression: runs are matched by input, so a second call of the same check
  // showed the first call's finished run until its own was announced.
  test("a run announced before the call was made is an earlier call's", () => {
    useCheckRunsStore.getState().record(THREAD, {
      runId: 'run0',
      kind: 'lint',
      path: PATH,
      inputKey: checkInputKey({ kind: 'lint' }),
      startedAt: Date.parse('2026-12-10T10:00:00Z'),
    });
    renderRun({ kind: 'lint' }, undefined, { timestamp: '2026-12-10T10:00:30Z' });
    expect(screen.getByTestId('check-run-starting')).toBeTruthy();
    expect(apiMock.readFile).not.toHaveBeenCalled();
  });

  // Regression: a call whose session ended while it ran said "Starting…" forever.
  test('a call that stopped without a run or a result shows that it was interrupted', () => {
    renderRun({ kind: 'lint' }, undefined, { running: false });
    expect(screen.getByTestId('check-run-interrupted')).toBeTruthy();
    expect(screen.queryByTestId('check-run-starting')).toBeNull();
  });

  test('before the announcement it shows that the run is starting', () => {
    renderRun({ kind: 'lint' });
    expect(screen.getByTestId('check-run-starting')).toBeTruthy();
    expect(apiMock.readFile).not.toHaveBeenCalled();
  });

  test('a finished call reads the progress path from its result, after a reload', async () => {
    apiMock.readFile.mockResolvedValue(ok({ content: testRun('failed') }));
    renderRun({ kind: 'test' }, envelope(`test FAILED (exit 1, 2.0s)\nprogressPath: ${PATH}`));
    open();
    await waitFor(() => expect(apiMock.readFile).toHaveBeenCalledWith(PATH));
    expect(await screen.findByTestId('test-progress')).toBeTruthy();
  });

  test('when the file is gone, the summary shows instead of an error', async () => {
    apiMock.readFile.mockResolvedValue(err(new Error('ENOENT')));
    renderRun(
      { kind: 'lint' },
      envelope(`lint FAILED (exit 1, 1.0s)\nerror src/a.ts:3:5 nope\nprogressPath: ${PATH}`),
    );
    open();
    const summary = await screen.findByTestId('check-run-summary');
    expect(summary.textContent).toContain('error src/a.ts:3:5 nope');
  });

  test('a finished call shows the command it ran', async () => {
    apiMock.readFile.mockResolvedValue(ok({ content: testRun('failed') }));
    renderRun(
      { kind: 'test', scope: ['src/a.test.ts'] },
      envelope(
        `test FAILED (exit 1, 2.0s)\n$ bun test src/a.test.ts  (in /repo)\nprogressPath: ${PATH}`,
      ),
    );
    open();
    const command = screen.getByTestId('check-run-command');
    expect(command.textContent).toBe('$ bun test src/a.test.ts');
    // The working directory is in the app's tooltip, not a native title.
    expect(command).not.toHaveAttribute('title');
    fireEvent.pointerEnter(command, { pointerType: 'mouse' });
    fireEvent.mouseEnter(command);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('/repo');
    expect(screen.queryByTestId('check-run-scope')).toBeNull();
    await flushAsyncUpdates();
  });

  test('a running call shows the scope and filter it asked for', () => {
    renderRun({ kind: 'test', scope: ['src/a.test.ts', 'src/b.test.ts'], filter: 'breaks' });
    const scope = screen.getByTestId('check-run-scope');
    expect(scope.textContent).toContain('src/a.test.ts');
    expect(scope.textContent).toContain('src/b.test.ts');
    expect(scope.textContent).toContain('breaks');
  });

  test('a call without scope, filter or command shows no details', () => {
    renderRun({ kind: 'lint' });
    expect(screen.queryByTestId('check-run-scope')).toBeNull();
    expect(screen.queryByTestId('check-run-command')).toBeNull();
  });

  test('a call that could not run shows its message', () => {
    renderRun(
      { kind: 'lint' },
      envelope('No lint command detected in /repo. Pass "command" to run one.'),
    );
    expect(screen.getByTestId('check-run-summary').textContent).toContain(
      'No lint command detected',
    );
  });
});

describe('dispatchToolCard for checks', () => {
  const card = (name: string, parsed: JsonObject, output?: string) =>
    renderWithProviders(
      <>
        {dispatchToolCard({ name, parsed, output, displayTime: null, renderToolCall: () => null })}
      </>,
    );

  test('a test run through Bash stays a plain Bash card, without the widget', () => {
    card(
      'Bash',
      { command: 'npx vitest run' },
      ' ❯ src/a.test.ts (3 tests | 1 failed)\n      Tests  1 failed | 2 passed (3)',
    );
    expect(screen.queryByTestId('test-progress')).toBeNull();
    expect(screen.queryByTestId('check-run-card')).toBeNull();
  });

  test('a funny_run_checks call gets the check card', () => {
    card('mcp__funny__funny_run_checks', { kind: 'test' });
    expect(screen.getByTestId('check-run-card')).toBeTruthy();
  });
});

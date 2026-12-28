import { describe, expect, test } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';

import { PendingToolCallsContext } from '@/components/thread/pending-tool-calls-context';

import { flushAsyncUpdates, renderWithProviders } from '../helpers/render';

const { ToolCallGroup } = await import('@/components/ToolCallGroup');

const LIVE_PENDING: ReadonlySet<string> = new Set(['live']);
const NONE_PENDING: ReadonlySet<string> = new Set();

describe('ToolCallGroup', () => {
  test('a group of mixed browser actions is titled by its server', () => {
    const calls = [
      { id: 'a', name: 'mcp__funny_browser__browser_snapshot', input: '{}' },
      { id: 'b', name: 'mcp__funny_browser__browser_act', input: { action: 'click', ref: 'e1' } },
    ];
    renderWithProviders(<ToolCallGroup name="mcp__funny_browser" calls={calls} />);
    expect(screen.getByRole('button')).toHaveTextContent(/^Browser×2/);
  });

  test.each([
    ['Agent', { description: 'Read the docs' }, false],
    ['Bash', { command: 'bun test' }, true],
    ['Bash', { command: 'bun test', description: 'Run the tests' }, false],
  ] as const)('a collapsed %s group sets only code in monospace', (name, input, mono) => {
    renderWithProviders(
      <PendingToolCallsContext.Provider value={LIVE_PENDING}>
        <ToolCallGroup name={name} calls={[{ id: 'live', name, input }]} renderCall={() => null} />
      </PendingToolCallsContext.Provider>,
    );
    const summary = screen.getByTestId('tool-call-group-last-summary');
    expect(summary.classList.contains('font-mono')).toBe(mono);
  });

  test.each<[string, Record<string, string>[], string]>([
    ['Bash', [{ command: 'echo first' }, { command: 'bun test' }], 'bun test'],
    ['Grep', [{ pattern: 'foo' }, { pattern: 'bar' }], 'bar'],
    ['Read', [{ file_path: '/a/one.ts' }, { file_path: '/a/two.ts' }], '/a/two.ts'],
    [
      'mcp__funny__funny_read_thread',
      [{ thread: 't1' }, { url: 'https://x.dev' }],
      'https://x.dev',
    ],
  ])(
    'collapsed %s group shows the latest call only while one runs',
    async (name, inputs, expected) => {
      const calls = inputs.map((input, i) => ({ id: i === 1 ? 'live' : 'done', name, input }));
      const group = (pending: ReadonlySet<string>) => (
        <PendingToolCallsContext.Provider value={pending}>
          <ToolCallGroup name={name} calls={calls} renderCall={() => null} />
        </PendingToolCallsContext.Provider>
      );
      const { rerender } = renderWithProviders(group(LIVE_PENDING));
      expect(screen.getByTestId('tool-call-group-last-summary')).toHaveTextContent(expected);
      rerender(group(NONE_PENDING));
      expect(screen.queryByTestId('tool-call-group-last-summary')).not.toBeInTheDocument();
      await flushAsyncUpdates();
    },
  );

  test('a running call shows how long it has run instead of "now"', async () => {
    const startedAt = new Date(Date.now() - 83_000).toISOString();
    const calls = [
      { id: 'done', name: 'Bash', input: { command: 'ls' }, timestamp: startedAt },
      { id: 'live', name: 'Bash', input: { command: 'sleep 99' }, timestamp: startedAt },
    ];
    const { rerender } = renderWithProviders(
      <PendingToolCallsContext.Provider value={LIVE_PENDING}>
        <ToolCallGroup name="Bash" calls={calls} timestamp={startedAt} renderCall={() => null} />
      </PendingToolCallsContext.Provider>,
    );
    expect(screen.getByRole('button')).toHaveTextContent(/1m 23s/);

    rerender(
      <PendingToolCallsContext.Provider value={NONE_PENDING}>
        <ToolCallGroup name="Bash" calls={calls} timestamp={startedAt} renderCall={() => null} />
      </PendingToolCallsContext.Provider>,
    );
    expect(screen.getByRole('button')).not.toHaveTextContent(/1m 23s/);
    await flushAsyncUpdates();
  });
});

describe('ToolCallGroup open', () => {
  test('shows the total time, ticking with a spinner while a call runs', async () => {
    const first = new Date(Date.now() - 125_000).toISOString();
    const last = new Date(Date.now() - 5_000).toISOString();
    const calls = [
      { id: 'done', name: 'Bash', input: { command: 'ls' }, timestamp: first },
      { id: 'live', name: 'Bash', input: { command: 'sleep 99' }, timestamp: last },
    ];
    const { rerender } = renderWithProviders(
      <PendingToolCallsContext.Provider value={LIVE_PENDING}>
        <ToolCallGroup name="Bash" calls={calls} renderCall={() => null} />
      </PendingToolCallsContext.Provider>,
    );
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByTestId('tool-call-group-time')).toHaveTextContent('2m 5s');
    expect(screen.getByTestId('tool-call-group-running')).toBeInTheDocument();

    rerender(
      <PendingToolCallsContext.Provider value={NONE_PENDING}>
        <ToolCallGroup name="Bash" calls={calls} renderCall={() => null} />
      </PendingToolCallsContext.Provider>,
    );
    expect(screen.getByTestId('tool-call-group-time')).toHaveTextContent('2m 0s');
    expect(screen.queryByTestId('tool-call-group-running')).not.toBeInTheDocument();
    await flushAsyncUpdates();
  });
});

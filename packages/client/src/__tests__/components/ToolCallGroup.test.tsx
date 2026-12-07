import { describe, expect, test } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';

import { PendingToolCallsContext } from '@/components/thread/pending-tool-calls-context';

import { flushAsyncUpdates, renderWithProviders } from '../helpers/render';

const { ToolCallGroup } = await import('@/components/ToolCallGroup');

const LIVE_PENDING: ReadonlySet<string> = new Set(['live']);
const NONE_PENDING: ReadonlySet<string> = new Set();

describe('ToolCallGroup', () => {
  test.each<[string, Record<string, string>[], string]>([
    ['Bash', [{ command: 'echo first' }, { command: 'bun test' }], 'bun test'],
    ['Grep', [{ pattern: 'foo' }, { pattern: 'bar' }], 'bar'],
    ['Read', [{ file_path: '/a/one.ts' }, { file_path: '/a/two.ts' }], '/a/two.ts'],
    [
      'mcp__funny__funny_read_thread',
      [{ thread: 't1' }, { url: 'https://x.dev' }],
      'https://x.dev',
    ],
  ])('collapsed %s group shows the latest call', async (name, inputs, expected) => {
    renderWithProviders(
      <ToolCallGroup
        name={name}
        calls={inputs.map((input, i) => ({ id: `c${i}`, name, input }))}
        renderCall={() => null}
      />,
    );
    expect(screen.getByTestId('tool-call-group-last-summary')).toHaveTextContent(expected);
    fireEvent.click(screen.getByRole('button'));
    expect(screen.queryByTestId('tool-call-group-last-summary')).not.toBeInTheDocument();
    await flushAsyncUpdates();
  });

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

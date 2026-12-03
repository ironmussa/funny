import { describe, expect, test } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';

import { flushAsyncUpdates, renderWithProviders } from '../helpers/render';

const { ToolCallGroup } = await import('@/components/ToolCallGroup');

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
});

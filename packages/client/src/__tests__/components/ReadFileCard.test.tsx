import { describe, expect, test } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';

import { ReadFileCard } from '@/components/tool-cards/ReadFileCard';

import { flushAsyncUpdates, renderWithProviders } from '../helpers/render';

const OUTPUT = '   1→const answer = 42;\n   2→export default answer;';

describe('ReadFileCard', () => {
  // Cursor ACP reads can arrive with no path (upstream metadata bug, issue #9).
  test.each([
    ['absent', {}],
    ['empty', { file_path: '' }],
  ])('shows a degraded card when file_path is %s', async (_case, parsed) => {
    renderWithProviders(<ReadFileCard parsed={parsed} output={OUTPUT} />);

    fireEvent.click(screen.getByRole('button', { name: /Read File/ }));

    expect(screen.getByTestId('read-file-path-unavailable')).toHaveTextContent('path unavailable');
    expect(screen.getAllByText('path unavailable')).toHaveLength(2);
    expect(screen.queryByText(/unknown/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId('read-file-open-link')).not.toBeInTheDocument();
    expect(screen.queryByTestId('read-file-toggle-markdown')).not.toBeInTheDocument();
    expect(screen.getByTestId('read-file-copy')).toBeInTheDocument();
    expect(screen.getByText('const answer = 42;')).toBeInTheDocument();
    expect(screen.getByText('1')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    await flushAsyncUpdates();
  });

  test('keeps the open link, file name and extension badge when file_path is present', async () => {
    renderWithProviders(
      <ReadFileCard parsed={{ file_path: '/repo/src/answer.ts' }} output={OUTPUT} />,
    );

    expect(screen.queryByTestId('read-file-open-link')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Read File/ }));

    expect(screen.getByTestId('read-file-open-link')).toBeInTheDocument();
    expect(screen.queryByTestId('read-file-path-unavailable')).not.toBeInTheDocument();

    expect(screen.getByText('answer.ts')).toBeInTheDocument();
    expect(screen.getByText('ts')).toBeInTheDocument();
    expect(screen.queryByText('path unavailable')).not.toBeInTheDocument();
    await flushAsyncUpdates();
  });

  test('draws the code at the size of the other tool cards, not of the message text', async () => {
    const { container } = renderWithProviders(
      <ReadFileCard parsed={{ file_path: '/repo/src/answer.ts' }} output={OUTPUT} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Read File/ }));
    await flushAsyncUpdates();
    expect(container.querySelector('pre')).toHaveClass('font-mono', 'text-xs');
  });

  test('a read without output cannot open, so it keeps showing its file', async () => {
    renderWithProviders(<ReadFileCard parsed={{ file_path: '/repo/src/answer.ts' }} />);
    expect(screen.getByTestId('read-file-open-link')).toBeInTheDocument();
    await flushAsyncUpdates();
  });
});

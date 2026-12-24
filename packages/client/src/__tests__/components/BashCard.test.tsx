import { describe, expect, test, mock } from 'bun:test';

import { fireEvent, render, screen } from '@testing-library/react';

import { BashCard } from '@/components/tool-cards/BashCard';

import { flushAsyncUpdates } from '../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

describe('BashCard', () => {
  test('renders object-valued commands without throwing', async () => {
    render(
      <BashCard
        parsed={{ command: { cmd: 'npm', args: ['test'] } }}
        output="tests passed"
        author="shell"
      />,
    );

    expect(screen.getByText(/"cmd": "npm"/)).toBeInTheDocument();
    expect(screen.getByText('tests passed')).toBeInTheDocument();
    await flushAsyncUpdates();
  });

  test('keeps agent-run command output collapsed by default', async () => {
    render(<BashCard parsed={{ command: 'bun test' }} output="tests passed" />);

    expect(screen.getByRole('button', { name: /tools\.runCommand/i })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(screen.queryByText('tests passed')).not.toBeInTheDocument();
    await flushAsyncUpdates();
  });

  test('opens shell escape command output by default', async () => {
    render(<BashCard parsed={{ command: 'bun test' }} output="tests passed" author="shell" />);

    expect(screen.getByRole('button', { name: /tools\.runCommand/i })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByText('bun test')).toBeInTheDocument();
    expect(screen.getByText('tests passed')).toBeInTheDocument();
    await flushAsyncUpdates();
  });
});

// A theme can hide a collapsed card's outline (Minimal sets
// --tool-card-border-color: transparent); an open card always shows it.
test('BashCard marks its container expanded so it keeps a border when open', async () => {
  const { container } = render(<BashCard parsed={{ command: 'bun test' }} output="ok" />);
  const card = container.firstElementChild!;
  expect(card).toHaveAttribute('data-expanded', 'false');
  expect(card.className).toContain('tool-card-frame');

  fireEvent.click(screen.getByRole('button', { name: /tools\.runCommand/i }));
  expect(card).toHaveAttribute('data-expanded', 'true');
  await flushAsyncUpdates();
});

describe('BashCard search output', () => {
  test('shows rg output grouped by file', async () => {
    render(
      <BashCard
        parsed={{ command: 'rg -n "lint" src' }}
        output={'src/a.ts:4:const lint = 1;\nsrc/a.ts:9:lint();'}
        author="shell"
      />,
    );

    expect(screen.getByTestId('command-output-search')).toBeInTheDocument();
    expect(screen.getAllByText('src/a.ts')).toHaveLength(1);
    expect(screen.getByText('const lint = 1;')).toBeInTheDocument();
    expect(screen.getByText('9')).toBeInTheDocument();
    await flushAsyncUpdates();
  });
});

test('a running command spins in its header, and beside "waiting for output" when open', async () => {
  const { container } = render(<BashCard parsed={{ command: 'bun test' }} running />);
  const toggle = screen.getByRole('button', { name: /tools\.runCommand/i });

  expect(toggle.querySelector('.animate-spin')).not.toBeNull();

  fireEvent.click(toggle);

  expect(toggle.querySelector('.animate-spin')).toBeNull();
  expect(
    screen.getByTestId('command-output-waiting').querySelector('.animate-spin'),
  ).not.toBeNull();
  expect(container.querySelectorAll('.animate-spin')).toHaveLength(1);
  await flushAsyncUpdates();
});

test('a command that ended without output says so and does not spin', async () => {
  const { container } = render(<BashCard parsed={{ command: 'mkdir x' }} author="shell" />);

  expect(screen.getByText('tools.noOutput')).toBeInTheDocument();
  expect(screen.queryByText('tools.waitingForOutput')).not.toBeInTheDocument();
  expect(container.querySelector('.animate-spin')).toBeNull();
  await flushAsyncUpdates();
});

test('the header names the command only while it runs', () => {
  const parsed = { command: 'bun test' };
  const { rerender } = render(<BashCard parsed={parsed} running />);
  expect(screen.getByText('bun test')).toBeInTheDocument();
  rerender(<BashCard parsed={parsed} output="ok" />);
  expect(screen.queryByText('bun test')).not.toBeInTheDocument();
  // A row of an open group has no other text.
  rerender(<BashCard parsed={parsed} output="ok" hideLabel />);
  expect(screen.getByText('bun test')).toBeInTheDocument();
});

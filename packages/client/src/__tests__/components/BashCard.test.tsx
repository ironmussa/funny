import { describe, expect, test, mock } from 'bun:test';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';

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

test('a running command spins in its header, open or closed', async () => {
  const { container } = render(<BashCard parsed={{ command: 'bun test' }} running />);
  const toggle = screen.getByRole('button', { name: /tools\.runCommand/i });

  expect(toggle.querySelector('.animate-spin')).not.toBeNull();

  fireEvent.click(toggle);

  expect(toggle.querySelector('.animate-spin')).not.toBeNull();
  // No output yet: no output section, neither "waiting" nor "no output".
  expect(screen.queryByText('tools.output')).not.toBeInTheDocument();
  expect(container.querySelectorAll('.animate-spin')).toHaveLength(1);
  await flushAsyncUpdates();
});

test('a command that ended without output says so and does not spin', async () => {
  const { container } = render(<BashCard parsed={{ command: 'mkdir x' }} author="shell" />);

  expect(screen.getByText('tools.noOutput')).toBeInTheDocument();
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

describe('BashCard description and options', () => {
  const DESCRIBED = { command: 'bun run build', description: 'Build every package' };

  test('a finished, collapsed card shows the description, not the command', () => {
    render(<BashCard parsed={DESCRIBED} output="ok" />);
    expect(screen.getByRole('button')).toHaveTextContent('Build every package');
    expect(screen.queryByText('bun run build')).not.toBeInTheDocument();
  });

  test('a finished, collapsed card without a description shows only its name', () => {
    render(<BashCard parsed={{ command: 'bun test' }} output="ok" />);
    expect(screen.getByRole('button')).toHaveTextContent(/^tools\.runCommand$/);
  });

  test('an open card shows each field by name with its value, and the command', async () => {
    render(
      <BashCard
        parsed={{
          ...DESCRIBED,
          timeout: 300_000,
          run_in_background: true,
          dangerouslyDisableSandbox: true,
        }}
        output="ok"
      />,
    );
    fireEvent.click(screen.getByRole('button'));
    const field = (name: string) => screen.getByTestId(`call-field-${name}`);
    expect(field('description')).toHaveTextContent('descriptionBuild every package');
    expect(field('timeout')).toHaveTextContent('timeout5m');
    expect(field('run_in_background')).toHaveTextContent('true');
    expect(field('dangerouslyDisableSandbox')).toHaveTextContent('true');
    expect(screen.getByText('bun run build')).toBeInTheDocument();
    await flushAsyncUpdates();
  });

  test('an open card with only a command has no other fields', async () => {
    render(<BashCard parsed={{ command: 'bun test' }} output="ok" author="shell" />);
    expect(screen.queryByTestId('call-fields')).not.toBeInTheDocument();
    await flushAsyncUpdates();
  });

  test.each([
    ['whole', 'gh pr merge 811 && gh pr merge 807'],
    ['cut short', 'gh pr merge 811 && gh…'],
  ])('a description that repeats the command (%s) gives way to toolSummary', (_, description) => {
    render(
      <BashCard
        parsed={{
          command: 'gh pr merge 811 && gh pr merge 807',
          description,
          toolSummary: 'Merge both pull requests',
        }}
      />,
    );
    expect(screen.getByRole('button')).toHaveTextContent('Merge both pull requests');
  });
});

test('a row of an open group keeps its text when it opens, with the arrow after it', () => {
  const parsed = { command: 'bun run build', description: 'Build every package' };
  const { rerender } = render(<BashCard parsed={parsed} output="ok" hideLabel />);
  const row = screen.getByRole('button', { name: /Build every package/ });
  const arrow = () => row.querySelector('svg');
  expect(arrow()).toHaveClass('order-1');
  fireEvent.click(row);
  expect(row).toHaveTextContent('Build every package');
  // A card with its name has the arrow beside the name.
  rerender(<BashCard parsed={parsed} output="ok" />);
  expect(arrow()).not.toHaveClass('order-1');
});

describe('BashCard command line', () => {
  test('a row of a group shows its command highlighted, with its whole text', async () => {
    const command = 'grep -n "a < b" src/a.ts';
    const { container } = render(<BashCard parsed={{ command }} hideLabel />);
    await waitFor(() => expect(container.querySelector('.hljs-title')).toHaveTextContent('grep'));
    expect(container.querySelector('.hljs-string')).toHaveTextContent('"a < b"');
    expect(screen.getByRole('button')).toHaveTextContent(command);
  });

  test('a long script keeps the text after the highlighted start', async () => {
    const command = `echo ${'word '.repeat(200)}end`;
    const { container } = render(<BashCard parsed={{ command }} hideLabel />);
    await waitFor(() =>
      expect(container.querySelector('.hljs-built_in, .hljs-title')).not.toBeNull(),
    );
    expect(screen.getByRole('button')).toHaveTextContent(command);
  });

  test("the agent's description is prose, not highlighted", async () => {
    const { container } = render(
      <BashCard parsed={{ command: 'git log', description: 'List git commits' }} hideLabel />,
    );
    await flushAsyncUpdates();
    expect(screen.getByRole('button')).toHaveTextContent('List git commits');
    expect(container.querySelector('[class*="hljs-"]')).toBeNull();
  });
});

import { describe, expect, test } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';

import { ToolCallCard } from '@/components/ToolCallCard';

import { flushAsyncUpdates, renderWithProviders } from '../helpers/render';

const FILE = '/repo/src/a.ts';

describe("a finished, collapsed card shows the agent's own words", () => {
  test.each([
    ['Agent', { description: 'Read the docs', prompt: 'p' }, 'Read the docs'],
    ['Command', { label: 'Deploy', command: 'bun deploy.ts', status: 'exited' }, 'Deploy'],
    ['Monitor', { description: 'Watch the run', command: 'tail -f x' }, 'Watch the run'],
    ['Tool', { description: 'Run view', toolSummary: 'Check the queue' }, 'Check the queue'],
    ['mcp__funny__funny_run_command', { label: 'Build', command: 'bun run build' }, 'Build'],
  ])('%s', async (name, input, words) => {
    renderWithProviders(<ToolCallCard name={name} input={input} output="ok" />);
    expect(screen.getByText(words)).toBeInTheDocument();
    await flushAsyncUpdates();
  });

  test.each([
    ['Command', { command: 'bun deploy.ts', status: 'exited' }, 'bun deploy.ts'],
    ['Grep', { pattern: 'needle' }, 'needle'],
    ['mcp__linear__search', { query: 'needle' }, 'needle'],
  ])('%s without words still shows only its name', async (name, input, value) => {
    renderWithProviders(<ToolCallCard name={name} input={input} output="ok" />);
    expect(screen.queryByText(value)).not.toBeInTheDocument();
    await flushAsyncUpdates();
  });
});

test('an open subagent card shows its kind, model and that nobody waits for it', async () => {
  renderWithProviders(
    <ToolCallCard
      name="Agent"
      input={{
        description: 'Look',
        subagent_type: 'Explore',
        model: 'haiku',
        run_in_background: true,
      }}
      output="done"
    />,
  );
  fireEvent.click(screen.getByTestId('task-card-toggle'));
  expect(screen.getByTestId('call-field-subagent_type')).toHaveTextContent('Explore');
  expect(screen.getByTestId('call-field-model')).toHaveTextContent('haiku');
  expect(screen.getByTestId('call-field-run_in_background')).toHaveTextContent('true');
  await flushAsyncUpdates();
});

test('an open Read card says which lines were read', async () => {
  renderWithProviders(
    <ToolCallCard
      name="Read"
      input={{ file_path: FILE, offset: 10, limit: 5 }}
      output="10→x"
      hideLabel
    />,
  );
  expect(screen.getByTestId('read-file-range')).toBeInTheDocument();
  await flushAsyncUpdates();
});

test.each([true, false])('an Edit card marks replace_all: %p', async (replaceAll) => {
  renderWithProviders(
    <ToolCallCard
      name="Edit"
      input={{ file_path: FILE, old_string: 'a', new_string: 'b', replace_all: replaceAll }}
      output="ok"
    />,
  );
  expect(screen.queryAllByTestId('edit-file-replace-all')).toHaveLength(replaceAll ? 1 : 0);
  await flushAsyncUpdates();
});

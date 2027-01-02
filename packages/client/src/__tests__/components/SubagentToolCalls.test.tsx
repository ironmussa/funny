import { beforeAll, describe, expect, test } from 'bun:test';

import { fireEvent, screen, within } from '@testing-library/react';

import { PendingToolCallsContext } from '@/components/thread/pending-tool-calls-context';

import { flushAsyncUpdates, renderWithProviders } from '../helpers/render';

const RUNNING: ReadonlySet<string> = new Set(['task']);

const { ToolCallCard } = await import('@/components/ToolCallCard');
const { ToolCallGroup } = await import('@/components/ToolCallGroup');

describe('Subagent tool calls', () => {
  beforeAll(async () => {
    // Load the lazy renderer before assertions use Testing Library's short timeout.
    await import('react-markdown');
  });

  test.each(['Task', 'Agent'])(
    '%s parses the tools-used header before rendering Markdown',
    async (name) => {
      const report =
        '<tools-used-before-summary>WebFetch</tools-used-before-summary>\n**Sandbox report**';
      renderWithProviders(
        <ToolCallCard
          name={name}
          input={{ description: 'Read sandbox docs' }}
          output={name === 'Task' ? JSON.stringify([{ type: 'text', text: report }]) : report}
        />,
      );
      fireEvent.click(screen.getByTestId('task-card-toggle'));
      expect(screen.getByText('WebFetch')).toBeInTheDocument();
      expect(await screen.findByText('Sandbox report', { selector: 'strong' })).toBeInTheDocument();
      expect(screen.getByTestId('task-card')).not.toHaveTextContent('tools-used-before-summary');
      await flushAsyncUpdates();
    },
  );

  test('a metadata-only completed result does not show a running indicator', async () => {
    renderWithProviders(
      <ToolCallCard
        name="Agent"
        input={{ description: 'Read sandbox docs' }}
        output="<tools-used-before-summary>WebFetch</tools-used-before-summary>"
      />,
    );
    fireEvent.click(screen.getByTestId('task-card-toggle'));
    expect(screen.getByText('WebFetch')).toBeInTheDocument();
    expect(screen.getByTestId('task-card').querySelector('.animate-spin')).toBeNull();
    await flushAsyncUpdates();
  });

  test.each([
    'Report mentioning <tools-used-before-summary>WebFetch</tools-used-before-summary>',
    '<tools-used-before-summary>WebFetch',
  ])('preserves report content and incomplete headers: %s', async (output) => {
    renderWithProviders(
      <ToolCallCard name="Agent" input={{ description: 'Read sandbox docs' }} output={output} />,
    );
    fireEvent.click(screen.getByTestId('task-card-toggle'));
    expect(await screen.findByText(output)).toBeInTheDocument();
    await flushAsyncUpdates();
  });

  test.each(['Task', 'Agent'])('%s expands grouped commands and their output', async (name) => {
    // A subagent still at work opens on its calls.
    renderWithProviders(
      <PendingToolCallsContext.Provider value={RUNNING}>
        <ToolCallCard
          id="task"
          name={name}
          input={{ description: 'Inspect dependencies' }}
          childToolCalls={[
            { id: 'first', name: 'Bash', input: { command: 'echo first' }, output: 'First result' },
            {
              id: 'second',
              name: 'Bash',
              input: { command: 'echo second' },
              output: 'Second result',
            },
          ]}
        />
      </PendingToolCallsContext.Provider>,
    );

    const group = screen.getByRole('button', { name: /Run Command.*×2/ });
    expect(group).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(group);
    expect(group).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('button', { name: /echo first/ }));
    expect(screen.getByText('First result')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /echo second/ }));
    expect(screen.getByText('Second result')).toBeInTheDocument();
    fireEvent.click(group);
    expect(screen.queryByText('First result')).not.toBeInTheDocument();
    await flushAsyncUpdates();
  });

  test('grouped subagent commands show their own time', async () => {
    const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
    renderWithProviders(
      <PendingToolCallsContext.Provider value={RUNNING}>
        <ToolCallCard
          id="task"
          name="Agent"
          input={{ description: 'Inspect dependencies' }}
          childToolCalls={[
            {
              id: 'first',
              name: 'Bash',
              input: { command: 'echo first' },
              timestamp: minutesAgo(20),
            },
            {
              id: 'second',
              name: 'Bash',
              input: { command: 'echo second' },
              timestamp: minutesAgo(5),
            },
          ]}
        />
      </PendingToolCallsContext.Provider>,
    );

    const group = screen.getByRole('button', { name: /Run Command.*×2/ });
    expect(group).toHaveTextContent('20m');
    fireEvent.click(group);
    expect(screen.getByRole('button', { name: /echo first/ })).toHaveTextContent('20m');
    expect(screen.getByRole('button', { name: /echo second/ })).toHaveTextContent('5m');
    await flushAsyncUpdates();
  });

  test.each(['Task', 'Agent'])(
    '%s renders groups and cards without leading tool icons and with right-side chevrons',
    async (name) => {
      const call = {
        id: 'agent',
        name,
        input: { description: 'Inspect dependencies' },
        output: 'Report',
      };
      renderWithProviders(
        <ToolCallGroup
          name={name}
          calls={[call]}
          renderCall={(item) => <ToolCallCard {...item} hideLabel />}
        />,
      );
      const group = screen.getByRole('button', { name: /Subagent/ });
      expect(group.querySelector('.lucide-bot')).not.toBeInTheDocument();
      expect(group.querySelector('.lucide-chevron-right')).toBeInTheDocument();
      fireEvent.click(group);
      const card = screen.getByTestId('task-card');
      const toggle = within(card).getByTestId('task-card-toggle');
      expect(toggle.querySelector('.lucide-bot')).not.toBeInTheDocument();
      expect(toggle.querySelector('.lucide-chevron-right')).toBeInTheDocument();
      await flushAsyncUpdates();
    },
  );
});

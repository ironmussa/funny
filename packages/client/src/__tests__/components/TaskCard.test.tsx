import { describe, expect, test, mock } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';

import { PendingToolCallsContext } from '@/components/thread/pending-tool-calls-context';
import { TaskCard } from '@/components/tool-cards/TaskCard';
import { ToolCallCard } from '@/components/ToolCallCard';

import { renderWithProviders } from '../helpers/render';

const RUNNING: ReadonlySet<string> = new Set(['tc-1']);

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const spinnerIn = (el: HTMLElement) => el.querySelector('.animate-spin');

describe('TaskCard', () => {
  test('a running subagent without output spins in its header and shows no body', () => {
    renderWithProviders(
      <TaskCard parsed={{ description: 'Map path' }} running displayTime={null} />,
    );

    const toggle = screen.getByTestId('task-card-toggle');
    expect(spinnerIn(toggle)).not.toBeNull();
    expect(screen.getByTestId('task-card').children).toHaveLength(1);
  });

  test('collapsed, the running spinner stays in the header', () => {
    renderWithProviders(
      <TaskCard parsed={{ description: 'Map path' }} running displayTime={null} />,
    );

    fireEvent.click(screen.getByTestId('task-card-toggle'));

    expect(spinnerIn(screen.getByTestId('task-card-toggle'))).not.toBeNull();
  });

  test('the description and the call count use the interface font: neither is code', () => {
    renderWithProviders(
      <TaskCard
        parsed={{ description: 'Map path' }}
        running
        childToolCalls={[{ id: 'c1', name: 'Read', input: {} }]}
      />,
    );

    expect(screen.getByText('Map path')).not.toHaveClass('font-mono');
    expect(screen.getByText(/tool calls/)).not.toHaveClass('font-mono');
  });

  test('a subagent that ended without output does not spin', () => {
    renderWithProviders(<TaskCard parsed={{ description: 'Map path' }} displayTime={null} />);

    expect(spinnerIn(screen.getByTestId('task-card'))).toBeNull();
  });

  test('a tool call card reads whether its call is in progress from the list', () => {
    renderWithProviders(
      <PendingToolCallsContext.Provider value={RUNNING}>
        <ToolCallCard id="tc-1" name="Agent" input={{ description: 'Map path' }} />
        <ToolCallCard id="tc-2" name="Agent" input={{ description: 'Done one' }} />
      </PendingToolCallsContext.Provider>,
    );

    const [running, done] = screen.getAllByTestId('task-card');
    expect(spinnerIn(running)).not.toBeNull();
    expect(spinnerIn(done)).toBeNull();
  });
});

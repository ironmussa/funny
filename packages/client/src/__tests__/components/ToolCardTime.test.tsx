import { describe, expect, test } from 'bun:test';

import { screen } from '@testing-library/react';

import { BashCard } from '@/components/tool-cards/BashCard';
import { ToolGroupFrame } from '@/components/ToolCallGroup';

import { renderWithProviders } from '../helpers/render';

describe("a tool card's time", () => {
  test('shows on hover once the call is done, always while it runs', () => {
    const card = (running: boolean) => (
      <BashCard parsed={{ command: 'ls' }} running={running} displayTime="6m" />
    );
    const { rerender } = renderWithProviders(card(false));
    expect(screen.getByText('6m')).toHaveClass('opacity-0', 'group-hover/tool-header:opacity-100');
    expect(screen.getByRole('button')).toHaveClass('group/tool-header');

    rerender(card(true));
    expect(screen.getByText('6m')).not.toHaveClass('opacity-0');
  });

  test('a group of calls does the same', () => {
    const group = (running: boolean) => (
      <ToolGroupFrame
        label="Run Command"
        count={2}
        displayTime="5m"
        running={running}
        expanded={false}
        onToggle={() => {}}
      />
    );
    const { rerender } = renderWithProviders(group(false));
    expect(screen.getByTestId('tool-call-group-time')).toHaveClass('opacity-0');
    expect(screen.getByRole('button')).toHaveClass('group/tool-header');

    rerender(group(true));
    expect(screen.getByTestId('tool-call-group-time')).not.toHaveClass('opacity-0');
  });
});

describe("a tool card's header", () => {
  test('its name, its command and its time have one gray', () => {
    const { rerender } = renderWithProviders(
      <BashCard parsed={{ command: 'ls' }} running displayTime="6m" />,
    );
    const tone = ['text-muted-foreground/75', 'group-hover/tool-header:text-muted-foreground'];
    for (const text of ['Run Command', 'ls', '6m']) {
      expect(screen.getByText(text)).toHaveClass(...tone);
      expect(screen.getByText(text)).not.toHaveClass('text-muted-foreground');
    }

    rerender(
      <ToolGroupFrame
        label="Run Command"
        count={2}
        summary="pwd"
        running
        expanded={false}
        onToggle={() => {}}
      />,
    );
    expect(screen.getByText('pwd')).toHaveClass(...tone);
  });
});

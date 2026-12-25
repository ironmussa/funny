import { describe, expect, test } from 'bun:test';

import { render, screen } from '@testing-library/react';

import { FilterDropdown } from '@/components/all-threads/FilterDropdown';
import { FilterButton } from '@/components/ui/filter-button';
import { FilterMenu, SortMenu } from '@/components/ui/filter-menu';
import { TooltipProvider } from '@/components/ui/tooltip';

describe('FilterButton', () => {
  test('keeps one height whether the filter is on or off', () => {
    render(
      <>
        <FilterButton data-testid="off" />
        <FilterButton active data-testid="on" />
        <FilterButton active tone="warning" data-testid="warning" />
      </>,
    );
    for (const id of ['off', 'on', 'warning']) expect(screen.getByTestId(id)).toHaveClass('h-7');
    expect(screen.getByTestId('on')).toHaveClass('bg-accent');
    expect(screen.getByTestId('off')).not.toHaveClass('bg-accent');
    expect(screen.getByTestId('warning')).toHaveClass('text-status-warning/80');
  });

  test('the filters of the thread lists and of the tool panels have the same height', () => {
    render(
      <TooltipProvider>
        <FilterDropdown
          testId="list"
          label="Status"
          options={[]}
          selected={new Set()}
          onToggle={() => {}}
        />
        <FilterMenu testId="panel" sections={[]} />
        <SortMenu testId="sort" value="" choices={[]} onChange={() => {}} />
      </TooltipProvider>,
    );
    for (const id of ['list', 'panel', 'sort']) expect(screen.getByTestId(id)).toHaveClass('h-7');
  });
});

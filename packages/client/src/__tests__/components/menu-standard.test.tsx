import { afterEach, describe, expect, mock, test } from 'bun:test';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { FilterDropdown } from '@/components/all-threads/FilterDropdown';
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

afterEach(cleanup);

// happy-dom has no scrollIntoView; cmdk scrolls the highlighted row into view.
Element.prototype.scrollIntoView ??= () => {};

// Every dropdown marks the picked choice at the row's end, whichever primitive draws
// it: before, branch and font pickers drew it at the start and Select at the end.
describe('the check of a picked choice', () => {
  test('a Command row draws it after the label, and says it is checked', () => {
    render(
      <Command>
        <CommandInput data-testid="search" />
        <CommandList>
          <CommandGroup>
            <CommandItem checked data-testid="picked">
              <span>master</span>
            </CommandItem>
            <CommandItem checked={false} data-testid="other">
              <span>develop</span>
            </CommandItem>
            <CommandItem data-testid="action">
              <span>Create branch</span>
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>,
    );
    const picked = screen.getByTestId('picked');
    expect(picked).toHaveAttribute('aria-checked', 'true');
    expect(picked.lastElementChild?.tagName.toLowerCase()).toBe('svg');
    expect(picked.lastElementChild).toHaveClass('opacity-100');
    expect(screen.getByTestId('other').lastElementChild).toHaveClass('opacity-0');
    // An action is not a choice: no check and no room kept for one.
    expect(screen.getByTestId('action').querySelector('svg')).toBeNull();
    expect(screen.getByTestId('action')).not.toHaveAttribute('aria-checked');
  });

  test('checkbox and radio menu items keep the room for it at the end', async () => {
    render(
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger>open</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuCheckboxItem checked data-testid="checkbox">
            One
          </DropdownMenuCheckboxItem>
          <DropdownMenuRadioGroup value="a">
            <DropdownMenuRadioItem value="a" data-testid="radio">
              A
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    for (const id of ['checkbox', 'radio']) {
      const item = await screen.findByTestId(id);
      expect(item).toHaveClass('pr-8');
      expect(item.querySelector('span')).toHaveClass('right-2');
    }
  });
});

describe('FilterDropdown', () => {
  const options = [
    { value: 'p1:auth', label: 'auth', detail: 'lane:auth' },
    { value: 'p1:pay', label: 'payments' },
  ];

  test('a click toggles an option and leaves the menu open', async () => {
    const onToggle = mock((_value: string) => {});
    const onOpen = mock(() => {});
    render(
      <FilterDropdown
        testId="lane"
        label="Lane"
        options={options}
        selected={new Set(['p1:auth'])}
        onToggle={onToggle}
        onOpen={onOpen}
      />,
    );
    fireEvent.click(screen.getByTestId('lane'));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('lane-option-p1:auth')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    fireEvent.click(screen.getByTestId('lane-option-p1:pay'));
    expect(onToggle).toHaveBeenCalledWith('p1:pay');
    expect(screen.getByTestId('lane-option-p1:pay')).toBeInTheDocument();
  });

  test('its search matches the label and the detail, not the value', async () => {
    render(
      <FilterDropdown
        testId="lane"
        label="Lane"
        options={options}
        selected={new Set()}
        onToggle={() => {}}
        search={{ placeholder: 'Search lanes' }}
      />,
    );
    fireEvent.click(screen.getByTestId('lane'));
    const search = await screen.findByTestId('lane-search');
    fireEvent.change(search, { target: { value: 'lane:' } });
    expect(screen.getByTestId('lane-option-p1:auth')).toBeInTheDocument();
    expect(screen.queryByTestId('lane-option-p1:pay')).toBeNull();
    fireEvent.change(search, { target: { value: 'p1' } });
    expect(screen.queryByTestId('lane-option-p1:auth')).toBeNull();
  });
});

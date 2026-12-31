import { describe, expect, test } from 'bun:test';

import { render } from '@testing-library/react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchBar } from '@/components/ui/search-bar';
import { Select, SelectTrigger } from '@/components/ui/select';
import { Tabs, TabsList } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

const searchBar = (variant: 'outline' | 'field') => (
  <SearchBar
    query=""
    onQueryChange={() => {}}
    totalMatches={0}
    resultLabel=""
    autoFocus={false}
    variant={variant}
  />
);

const toggle = (size?: 'xs') => (
  <ToggleGroup size={size}>
    <ToggleGroupItem value="a">A</ToggleGroupItem>
  </ToggleGroup>
);

/** The height class of the control itself (a toggle group takes its items'). */
function heightClass(element: React.ReactElement, selector = ':scope > *'): string | undefined {
  const { container } = render(element);
  const control = container.querySelector(selector);
  return [...(control?.classList ?? [])].find((name) => /^(h|size)-\d/.test(name));
}

// packages/client/CLAUDE.md, "Control heights": controls placed in one row line up.
describe('control heights', () => {
  test('form controls are 32px by default', () => {
    expect(heightClass(<Input />)).toBe('h-8');
    expect(heightClass(<Button>Save</Button>)).toBe('h-8');
    expect(heightClass(<Button size="icon-sm" />)).toBe('size-8');
    expect(
      heightClass(
        <Select>
          <SelectTrigger />
        </Select>,
        'button',
      ),
    ).toBe('h-8');
    expect(heightClass(toggle(), 'button')).toBe('h-8');
    expect(
      heightClass(
        <Tabs>
          <TabsList />
        </Tabs>,
        '[role=tablist]',
      ),
    ).toBe('h-8');
    expect(heightClass(searchBar('field'))).toBe('h-8');
  });

  test('toolbar controls are 28px', () => {
    expect(heightClass(<Input size="xs" />)).toBe('h-7');
    expect(heightClass(<Button size="xs">Go</Button>)).toBe('h-7');
    expect(heightClass(<Button size="icon-xs" />)).toBe('size-7');
    expect(
      heightClass(
        <Select>
          <SelectTrigger size="xs" />
        </Select>,
        'button',
      ),
    ).toBe('h-7');
    expect(heightClass(toggle('xs'), 'button')).toBe('h-7');
    expect(
      heightClass(
        <Tabs>
          <TabsList size="sm" />
        </Tabs>,
        '[role=tablist]',
      ),
    ).toBe('h-7');
    expect(heightClass(searchBar('outline'))).toBe('h-7');
  });
});

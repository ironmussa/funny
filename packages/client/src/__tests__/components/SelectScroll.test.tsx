/**
 * A select with more options than its menu can show must scroll: the popup
 * clips its overflow, so the list inside it has to be the scroller.
 */
import { expect, test } from 'bun:test';

import { render, screen } from '@testing-library/react';

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

test('the option list scrolls inside the height-limited popup', async () => {
  render(
    <Select defaultOpen>
      <SelectTrigger>
        <SelectValue placeholder="Pick" />
      </SelectTrigger>
      <SelectContent data-testid="select-popup">
        {Array.from({ length: 114 }, (_, index) => (
          <SelectItem key={index} value={String(index)}>
            {`Option ${index}`}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>,
  );

  // jsdom has no layout; PRCommitSelect.stories.tsx measures the scroll in a browser.
  expect(await screen.findByRole('listbox')).toHaveClass('min-h-0', 'overflow-y-auto');
  expect(screen.getByTestId('select-popup')).toHaveClass('flex', 'flex-col', 'overflow-hidden');
});

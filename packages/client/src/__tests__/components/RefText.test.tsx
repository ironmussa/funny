import { expect, test } from 'bun:test';

import { render, screen } from '@testing-library/react';

import { RefText } from '@/components/RefText';

const chip = (label: string) => <b data-testid={`chip-${label}`}>{label}</b>;

test('puts each reference in its place, every time it is named', () => {
  const { container } = render(
    <RefText
      text="Split #7 into parts. #7 gets the list, #78 does not."
      refs={[{ text: '#7', chip: chip('seven') }]}
    />,
  );
  expect(container.textContent).toBe('Split seven into parts. seven gets the list, #78 does not.');
  expect(screen.getAllByTestId('chip-seven')).toHaveLength(2);
});

test('a reference that starts like another one keeps its own chip', () => {
  const { container } = render(
    <RefText
      text="#7 replaced by #78"
      refs={[
        { text: '#7', chip: chip('issue') },
        { text: '#78', chip: chip('pr') },
      ]}
    />,
  );
  expect(container.textContent).toBe('issue replaced by pr');
});

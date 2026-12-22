import { describe, expect, mock, test } from 'bun:test';

import { fireEvent, render, screen } from '@testing-library/react';

import { Checkbox } from '@/components/ui/checkbox';
import { TriCheckbox } from '@/components/ui/tri-checkbox';

describe('TriCheckbox', () => {
  test('announces its three states as a checkbox', () => {
    const { rerender } = render(<TriCheckbox state="unchecked" data-testid="tri" />);
    expect(screen.getByRole('checkbox')).toHaveAttribute('aria-checked', 'false');

    rerender(<TriCheckbox state="checked" data-testid="tri" />);
    expect(screen.getByRole('checkbox')).toHaveAttribute('aria-checked', 'true');

    rerender(<TriCheckbox state="indeterminate" data-testid="tri" />);
    expect(screen.getByRole('checkbox')).toHaveAttribute('aria-checked', 'mixed');
  });

  test('hands the click to the caller and keeps the state it was given', () => {
    const onToggle = mock((e: React.MouseEvent<HTMLElement>) => e.shiftKey);
    render(<TriCheckbox state="unchecked" onToggle={onToggle} data-testid="tri" />);

    fireEvent.click(screen.getByTestId('tri'), { shiftKey: true });

    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onToggle.mock.results[0]?.value).toBe(true);
    expect(screen.getByTestId('tri')).toHaveAttribute('aria-checked', 'false');
  });

  test('a click does not reach a clickable row when the caller stops it', () => {
    const onRow = mock(() => {});
    render(
      // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- test fixture
      <div onClick={onRow}>
        <TriCheckbox state="unchecked" onToggle={(e) => e.stopPropagation()} data-testid="tri" />
      </div>,
    );

    fireEvent.click(screen.getByTestId('tri'));

    expect(onRow).not.toHaveBeenCalled();
  });

  test('uses the dense sizes of the list rows, without a widened hit area', () => {
    render(
      <>
        <TriCheckbox state="checked" data-testid="default" />
        <TriCheckbox state="checked" size="sm" data-testid="small" />
      </>,
    );
    expect(screen.getByTestId('default')).toHaveClass('size-3.5');
    expect(screen.getByTestId('small')).toHaveClass('size-3');
    expect(screen.getByTestId('default')).not.toHaveClass('after:-inset-x-3');
  });
});

describe('Checkbox indeterminate', () => {
  test('shows a mixed state', () => {
    render(<Checkbox indeterminate aria-label="some" data-testid="box" />);
    expect(screen.getByTestId('box')).toHaveAttribute('aria-checked', 'mixed');
  });
});

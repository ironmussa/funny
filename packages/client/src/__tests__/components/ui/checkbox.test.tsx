import { describe, expect, test } from 'bun:test';

import { render, screen } from '@testing-library/react';

import { Checkbox } from '@/components/ui/checkbox';

describe('Checkbox', () => {
  test('is the stock shadcn size with a hit area wider than the box, so it is easy to press', () => {
    render(<Checkbox aria-label="pick" data-testid="box" />);

    const box = screen.getByTestId('box');
    expect(box).toHaveClass('size-4', 'relative', 'after:absolute');
    expect(box).toHaveClass('after:-inset-x-3', 'after:-inset-y-2');
    expect(box).not.toHaveClass('size-3.5');
  });

  test('a disabled one looks disabled: it is a span, which `disabled:` styles never match', () => {
    render(<Checkbox aria-label="pick" data-testid="box" disabled />);

    const box = screen.getByTestId('box');
    expect(box).not.toHaveProperty('disabled');
    expect(box).toHaveAttribute('data-disabled');
    expect(box).toHaveClass('data-disabled:cursor-not-allowed', 'data-disabled:opacity-50');
  });
});

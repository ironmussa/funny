import { describe, expect, test } from 'bun:test';

import { render, screen } from '@testing-library/react';

import { Checkbox } from '@/components/ui/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';

describe('Checkbox', () => {
  test('a box and a radio are never filled with the primary color, which is black in light themes', () => {
    render(
      <>
        <Checkbox aria-label="off" data-testid="off" />
        <Checkbox aria-label="on" data-testid="on" checked />
        <RadioGroup value="a">
          <RadioGroupItem value="a" data-testid="radio-on" />
          <RadioGroupItem value="b" data-testid="radio-off" />
        </RadioGroup>
      </>,
    );
    for (const id of ['off', 'on', 'radio-on', 'radio-off']) {
      const control = screen.getByTestId(id);
      expect(control).toHaveClass('bg-choice', 'text-choice-foreground', 'choice-frame');
      // `border-*` gets the pale structural border color (globals.css), invisible here.
      expect(control.className).not.toContain('border-');
      expect(control.className).not.toContain('bg-primary');
    }
  });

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

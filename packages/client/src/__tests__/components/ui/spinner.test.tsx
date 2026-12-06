import { describe, expect, test } from 'bun:test';

import { render, screen } from '@testing-library/react';

import { Spinner } from '@/components/ui/spinner';

describe('Spinner', () => {
  test('spins a wrapping element, never the icon', () => {
    render(<Spinner data-testid="spinner" />);

    // A transform animated on an <svg> does not run on the compositor: the page
    // is repainted on every frame for as long as the spinner shows. Reinstalling
    // the shadcn original puts the animation back on the icon.
    const spinner = screen.getByTestId('spinner');
    expect(spinner.tagName).toBe('SPAN');
    expect(spinner).toHaveClass('animate-spin');
    const icon = spinner.querySelector('svg');
    expect(icon).not.toBeNull();
    expect(icon).not.toHaveClass('animate-spin');
  });

  test('takes its size and color from variants', () => {
    render(<Spinner data-testid="spinner" size="xs" tone="muted" />);

    expect(screen.getByTestId('spinner')).toHaveClass('icon-xs', 'text-muted-foreground');
  });

  test('is announced as a loading status', () => {
    render(<Spinner />);

    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
  });
});

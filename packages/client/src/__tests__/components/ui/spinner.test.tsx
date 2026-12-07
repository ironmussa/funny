import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { render, screen } from '@testing-library/react';
import { RefreshCw } from 'lucide-react';

import { Spinner } from '@/components/ui/spinner';

describe('Spinner', () => {
  test('spins a wrapping element, never the icon', () => {
    render(<Spinner data-testid="spinner" />);
    const turning = () => screen.getByTestId('spinner').querySelector('[data-slot="spinner-turn"]');

    // A transform animated on an <svg> does not run on the compositor: the page
    // is repainted on every frame for as long as the spinner shows. Reinstalling
    // the shadcn original puts the animation back on the icon.
    const spinner = screen.getByTestId('spinner');
    expect(spinner.tagName).toBe('SPAN');
    expect(turning()?.tagName).toBe('SPAN');
    expect(turning()).toHaveClass('animate-spin');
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

  test('turns another icon, and holds it still when it is not spinning', () => {
    const { rerender } = render(
      <Spinner data-testid="spinner" icon={RefreshCw} spinning={false} />,
    );

    const spinner = screen.getByTestId('spinner');
    expect(spinner.querySelector('svg')).toHaveClass('lucide-refresh-cw');
    expect(spinner.querySelector('.animate-spin')).toBeNull();
    expect(spinner).not.toHaveClass('[content-visibility:auto]');
    expect(screen.queryByRole('status')).toBeNull();

    rerender(<Spinner data-testid="spinner" icon={RefreshCw} spinning />);
    expect(spinner.querySelector('[data-slot="spinner-turn"]')).toHaveClass('animate-spin');
    expect(spinner.querySelector('svg')).not.toHaveClass('animate-spin');
  });

  // A spinner that turns offscreen still makes the browser produce frames: 49
  // of them in scrolled-out cards kept a large page's main thread half busy.
  test('the element that turns is inside one the browser skips while offscreen', () => {
    render(<Spinner data-testid="spinner" size="xs" />);

    const spinner = screen.getByTestId('spinner');
    // The sized element skips its content; the turning one is that content.
    expect(spinner).toHaveClass('icon-xs', '[content-visibility:auto]');
    expect(spinner).not.toHaveClass('animate-spin');
    expect(spinner.querySelector(':scope > [data-slot="spinner-turn"]')).toHaveClass(
      'animate-spin',
    );
  });

  test('is the only place in the client that uses the spin animation', () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
    const offenders = (readdirSync(src, { recursive: true }) as string[])
      .map((file) => file.replaceAll('\\', '/'))
      .filter((file) => /\.(ts|tsx)$/.test(file))
      .filter((file) => !file.startsWith('__tests__/') && file !== 'components/ui/spinner.tsx')
      .filter((file) => readFileSync(join(src, file), 'utf8').includes('animate-spin'));

    expect(offenders).toEqual([]);
  });
});

import { describe, expect, test } from 'bun:test';

import { DiffStats } from '@/components/DiffStats';

import { renderWithProviders } from '../helpers/render';

describe('DiffStats', () => {
  test('renders the shadcn chip badge, the one look for diff stats everywhere', () => {
    const { container } = renderWithProviders(
      <DiffStats linesAdded={21} linesDeleted={7} dirtyFileCount={4} />,
    );

    const chip = container.firstElementChild;
    expect(chip).toHaveAttribute('data-slot', 'badge');
    expect(chip).not.toHaveClass('border-border');
    expect(chip?.textContent).toBe('4·+21-7');
  });

  test('sizes the file icon like the other git stat chips', () => {
    const { container } = renderWithProviders(
      <DiffStats linesAdded={21} linesDeleted={7} dirtyFileCount={4} />,
    );

    expect(container.querySelector('svg')).toHaveClass('icon-chip');
  });
});

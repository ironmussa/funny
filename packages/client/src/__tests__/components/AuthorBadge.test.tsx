import { describe, expect, test, setDefaultTimeout } from 'bun:test';

/**
 * AuthorBadge — a user in a row's metadata is a chip, the same shape and
 * height as a branch chip (BranchBadge); a comment's header shows it plain.
 */
import { screen } from '@testing-library/react';

import { AuthorBadge } from '@/components/AuthorBadge';
import { BRANCH_CHIP_HEIGHT_PX } from '@/components/BranchBadge';

import { renderWithProviders } from '../helpers/render';

// The proof and pre-push run these files together under `bun test --parallel`; on a
// loaded machine a first render (cold module load) ran well past the 5 s default.
setDefaultTimeout(60_000);

describe('AuthorBadge', () => {
  test('is a chip by default, with the branch chip height, shape and text', () => {
    renderWithProviders(<AuthorBadge name="octocat" />);
    const chip = screen.getByTestId('author-badge');

    expect(chip).toHaveAttribute('data-variant', 'badge');
    expect(chip.style.getPropertyValue('--author-chip-height')).toBe(`${BRANCH_CHIP_HEIGHT_PX}px`);
    expect(chip).toHaveClass(
      'h-[var(--author-chip-height)]',
      'rounded-full',
      'font-medium',
      'text-2xs',
      'bg-muted',
      'border-0',
      'min-w-0',
      'shrink',
    );
    expect(chip).not.toHaveClass('shrink-0');
    expect(screen.getByText('octocat')).toHaveClass('truncate');
  });

  test('plain shows the avatar and name with no chip', () => {
    renderWithProviders(<AuthorBadge name="octocat" variant="plain" />);
    const plain = screen.getByTestId('author-badge');

    expect(plain).toHaveAttribute('data-variant', 'plain');
    expect(plain).not.toHaveClass('rounded-full');
    expect(plain).not.toHaveClass('bg-muted');
  });
});

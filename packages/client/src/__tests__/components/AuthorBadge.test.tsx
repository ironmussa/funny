import { describe, expect, test, setDefaultTimeout } from 'bun:test';

/**
 * AuthorBadge — a user in a row's metadata is a chip, the same as the issue
 * and PR chips beside it (GitStatBadge); a comment's header shows it plain.
 */
import { screen } from '@testing-library/react';

import { AuthorBadge, githubProfileUrl } from '@/components/AuthorBadge';

import { renderWithProviders } from '../helpers/render';

// The proof and pre-push run these files together under `bun test --parallel`; on a
// loaded machine a first render (cold module load) ran well past the 5 s default.
setDefaultTimeout(60_000);

describe('AuthorBadge', () => {
  test("is a chip by default, with the issue and PR chips' height, fill and text", () => {
    renderWithProviders(<AuthorBadge name="octocat" />);
    const chip = screen.getByTestId('author-badge');

    expect(chip).toHaveAttribute('data-variant', 'badge');
    // The GitStatBadge spec: the chip badge at `stat-group` size.
    expect(chip).toHaveClass(
      'h-chip',
      'rounded-full',
      'font-medium',
      'chip-text',
      'leading-none',
      'border-border',
      'bg-transparent',
      'text-muted-foreground',
      'min-w-0',
      'shrink',
    );
    expect(chip).not.toHaveClass('shrink-0', 'bg-muted');
    expect(screen.getByText('octocat')).toHaveClass('truncate');
  });

  test('plain shows the avatar and name with no chip', () => {
    renderWithProviders(<AuthorBadge name="octocat" variant="plain" />);
    const plain = screen.getByTestId('author-badge');

    expect(plain).toHaveAttribute('data-variant', 'plain');
    expect(plain).not.toHaveClass('rounded-full');
    expect(plain).not.toHaveClass('bg-muted');
  });

  test('with a GitHub login it links to the profile in a new tab', () => {
    renderWithProviders(<AuthorBadge name="octocat" githubLogin="octocat" />);
    const chip = screen.getByTestId('author-badge');

    expect(chip.tagName).toBe('A');
    expect(chip).toHaveAttribute('href', 'https://github.com/octocat');
    expect(chip).toHaveAttribute('target', '_blank');
    expect(chip).toHaveAttribute('rel', 'noopener noreferrer');
  });

  test('githubProfileUrl links a user to their profile and a bot to its app', () => {
    expect(githubProfileUrl('octocat')).toBe('https://github.com/octocat');
    expect(githubProfileUrl('dependabot[bot]')).toBe('https://github.com/apps/dependabot');
  });
});

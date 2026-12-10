import { describe, expect, test, vi } from 'bun:test';

import { act, fireEvent, render, screen } from '@testing-library/react';
import { Folder } from 'lucide-react';
import { cloneElement } from 'react';

import { PowerlineBar } from '@/components/ui/powerline-bar';

describe.each(['arrow', 'chips', 'plain'] as const)('PowerlineBar %s', (variant) => {
  test('renders a real repository link with its URL and no copy action', () => {
    render(
      <PowerlineBar
        variant={variant}
        segments={[
          {
            key: 'repo',
            label: 'acme/repo',
            color: '#7CB9E8',
            href: 'https://github.com/acme/repo',
            copyValue: 'do not copy',
          },
        ]}
      />,
    );
    const link = screen.getByRole('link', { name: 'acme/repo' });
    expect(link).toHaveAttribute('href', 'https://github.com/acme/repo');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).not.toHaveAttribute('role', 'button');
  });

  test('allows a picker to use the styled segment as a native button', () => {
    const open = vi.fn();
    const triggerProps = { onClick: open };
    render(
      <PowerlineBar
        variant={variant}
        segments={[
          {
            key: 'branch',
            label: 'main',
            color: '#7CB9E8',
            renderTrigger: (trigger) => cloneElement(trigger, triggerProps),
          },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'main' }));
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe('PowerlineBar theme variant', () => {
  const segments = [
    { key: 'project', label: 'funny', color: '#7CB9E8' },
    { key: 'branch', label: 'master', color: '#5a8fb8' },
  ];

  test('follows a theme switch without remounting', async () => {
    const html = document.documentElement;
    render(<PowerlineBar segments={segments} />);
    // The default (arrow) shape has no slash separator.
    expect(screen.queryByText('/')).not.toBeInTheDocument();

    await act(async () => {
      html.style.setProperty('--powerline-variant', 'plain');
      html.classList.add('theme-minimal');
      // MutationObserver callbacks run as microtasks.
      await Promise.resolve();
    });
    expect(screen.getByText('/')).toBeInTheDocument();

    await act(async () => {
      html.style.removeProperty('--powerline-variant');
      html.classList.remove('theme-minimal');
      await Promise.resolve();
    });
    expect(screen.queryByText('/')).not.toBeInTheDocument();
  });
});

describe('PowerlineBar plain icon color', () => {
  test("fills a segment's icon with its iconColor", () => {
    render(
      <PowerlineBar
        variant="plain"
        segments={[
          { key: 'project', label: 'funny', color: '#7CB9E8', iconColor: '#7CB9E8', icon: Folder },
        ]}
      />,
    );
    const segment = screen.getByTestId('powerline-segment-project');
    expect(segment.style.getPropertyValue('--segment-icon-color')).toBe('#7CB9E8');
    expect(segment.querySelector('svg')).toHaveClass('fill-[color:var(--segment-icon-color)]');
  });

  test('keeps the icon muted without an iconColor', () => {
    render(
      <PowerlineBar
        variant="plain"
        segments={[{ key: 'project', label: 'funny', color: '#7CB9E8', icon: Folder }]}
      />,
    );
    const segment = screen.getByTestId('powerline-segment-project');
    expect(segment.style.getPropertyValue('--segment-icon-color')).toBe('');
    expect(segment.querySelector('svg')).not.toHaveClass('fill-[color:var(--segment-icon-color)]');
  });
});

describe('PowerlineBar sm size', () => {
  test('is as tall as the stat chips beside it (h-chip, chip-text)', () => {
    render(
      <PowerlineBar
        variant="chips"
        size="sm"
        segments={[{ key: 'project', label: 'funny', color: '#7CB9E8', testId: 'seg' }]}
      />,
    );
    const segment = screen.getByTestId('seg');
    expect(segment).toHaveClass('h-chip');
    expect(segment.querySelector('span')).toHaveClass('chip-text');
  });

  // Regression: the project chip drew 10px icons beside the PR and diff chips'
  // 12px ones (shadcn Badge's size-3), so it looked smaller at the same height.
  test('draws its icon at the stat chips size (icon-chip)', () => {
    render(
      <PowerlineBar
        variant="chips"
        size="sm"
        segments={[
          { key: 'project', label: 'funny', color: '#7CB9E8', icon: Folder, testId: 'seg' },
        ]}
      />,
    );
    expect(screen.getByTestId('seg').querySelector('svg')).toHaveClass('icon-chip');
  });
});

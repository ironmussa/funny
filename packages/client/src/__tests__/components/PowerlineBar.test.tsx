import { describe, expect, test, vi } from 'bun:test';

import { fireEvent, render, screen } from '@testing-library/react';
import { Folder } from 'lucide-react';
import { cloneElement } from 'react';

import { PowerlineBar } from '@/components/ui/powerline-bar';

describe('PowerlineBar', () => {
  test('renders a real repository link with its URL and no copy action', () => {
    render(
      <PowerlineBar
        segments={[
          {
            key: 'repo',
            label: 'acme/repo',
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
        segments={[
          {
            key: 'branch',
            label: 'main',
            renderTrigger: (trigger) => cloneElement(trigger, triggerProps),
          },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'main' }));
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe('PowerlineBar look', () => {
  test('is text separated by a slash, with no background', () => {
    render(
      <PowerlineBar
        segments={[
          { key: 'project', label: 'funny' },
          { key: 'branch', label: 'master' },
        ]}
      />,
    );
    expect(screen.getAllByText('/')).toHaveLength(1);
    const segment = screen.getByTestId('powerline-segment-project');
    expect(segment).toHaveClass('text-muted-foreground');
    expect(segment.style.backgroundColor).toBe('');
  });

  test("the project has the sidebar's font, and the branch is monospace", () => {
    render(
      <PowerlineBar
        segments={[
          { key: 'project', label: 'funny' },
          { key: 'branch', label: 'master' },
        ]}
      />,
    );
    expect(screen.getByText('funny')).toHaveClass('font-sans', 'font-semibold');
    expect(screen.getByText('funny')).not.toHaveClass('font-mono');
    expect(screen.getByText('master')).toHaveClass('font-mono');
  });
});

describe('PowerlineBar icon color', () => {
  test("fills a segment's icon with its iconColor", () => {
    render(
      <PowerlineBar
        segments={[{ key: 'project', label: 'funny', iconColor: '#7CB9E8', icon: Folder }]}
      />,
    );
    const segment = screen.getByTestId('powerline-segment-project');
    expect(segment.style.getPropertyValue('--segment-icon-color')).toBe('#7CB9E8');
    expect(segment.querySelector('svg')).toHaveClass('fill-[color:var(--segment-icon-color)]');
  });

  test('keeps the icon muted without an iconColor', () => {
    render(<PowerlineBar segments={[{ key: 'project', label: 'funny', icon: Folder }]} />);
    const segment = screen.getByTestId('powerline-segment-project');
    expect(segment.style.getPropertyValue('--segment-icon-color')).toBe('');
    expect(segment.querySelector('svg')).not.toHaveClass('fill-[color:var(--segment-icon-color)]');
  });
});

describe('PowerlineBar size', () => {
  test('its text and its icon share one size', () => {
    render(
      <PowerlineBar segments={[{ key: 'project', label: 'funny', icon: Folder, testId: 'seg' }]} />,
    );
    const segment = screen.getByTestId('seg');
    expect(segment.querySelector('span')).toHaveClass('text-xs');
    expect(segment.querySelector('svg')).toHaveClass('icon-xs');
  });
});

describe('PowerlineBar whole labels', () => {
  // Regression: a long branch wrapped beside the project, leaving the project and its icon
  // floating between the branch's two lines.
  test('a branch that does not fit goes to its own line; cut labels stay on one', () => {
    const segments = [
      { key: 'project', label: 'funny', keepLabel: true },
      { key: 'branch', label: 'funny/a-very-long-branch-name' },
    ];
    const { rerender } = render(<PowerlineBar fullLabels segments={segments} data-testid="bar" />);
    expect(screen.getByTestId('bar')).toHaveClass('flex-wrap');
    rerender(<PowerlineBar segments={segments} data-testid="bar" />);
    expect(screen.getByTestId('bar')).not.toHaveClass('flex-wrap');
  });

  // Regression: whole labels wrap at any character, so a long branch broke "aries" into "arie/s".
  test('the project keeps its width beside a long branch', () => {
    render(
      <PowerlineBar
        fullLabels
        segments={[
          { key: 'project', label: 'aries', keepLabel: true },
          { key: 'branch', label: 'funny/a-very-long-branch-name-that-wraps' },
        ]}
      />,
    );
    expect(screen.getByTestId('powerline-segment-project')).toHaveClass('shrink-0');
    expect(screen.getByTestId('powerline-segment-branch')).not.toHaveClass('shrink-0');
  });
});

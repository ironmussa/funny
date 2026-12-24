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

describe('PowerlineBar sm size', () => {
  test('has the text size of the stat chips beside it (chip-text)', () => {
    render(
      <PowerlineBar size="sm" segments={[{ key: 'project', label: 'funny', testId: 'seg' }]} />,
    );
    const segment = screen.getByTestId('seg');
    expect(segment.querySelector('span')).toHaveClass('chip-text');
  });

  // Regression: the project chip drew 10px icons beside the PR and diff chips'
  // 12px ones (shadcn Badge's size-3), so it looked smaller at the same height.
  test('draws its icon at the stat chips size (icon-chip)', () => {
    render(
      <PowerlineBar
        size="sm"
        segments={[{ key: 'project', label: 'funny', icon: Folder, testId: 'seg' }]}
      />,
    );
    expect(screen.getByTestId('seg').querySelector('svg')).toHaveClass('icon-chip');
  });
});

import { describe, expect, test } from 'bun:test';

import { render, screen } from '@testing-library/react';

import { LabelBadge } from '@/components/ui/label-badge';

describe('LabelBadge', () => {
  test('takes the shadcn badge shape at the dense cards size and keeps its pastel color', () => {
    render(
      <LabelBadge tone="success" data-testid="chip">
        Low risk
      </LabelBadge>,
    );

    const chip = screen.getByTestId('chip');
    expect(chip).toHaveAttribute('data-slot', 'badge');
    expect(chip).toHaveClass('rounded-full', 'font-medium', 'h-chip', 'px-1.5', 'chip-text');
    expect(chip).toHaveClass('bg-[color:var(--label-bg)]');
    expect(chip.style.getPropertyValue('--label-bg')).not.toBe('');
  });
});

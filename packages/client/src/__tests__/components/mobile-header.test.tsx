import { describe, expect, test, vi } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { fireEvent, render, screen } from '@testing-library/react';

import { MobileHeader } from '@/components/mobile/MobileHeader';

// The phone's bar was 36px high around 40px buttons, with a 28px Back, copied in each screen.
describe('MobileHeader', () => {
  test('Back is a 44px button inside a taller bar', () => {
    const onBack = vi.fn();
    render(<MobileHeader title="Threads" onBack={onBack} />);

    expect(screen.getByTestId('mobile-header')).toHaveClass('h-[max(3.5rem,56px)]');
    const back = screen.getByTestId('mobile-header-back');
    expect(back).toHaveClass('size-touch');
    fireEvent.click(back);
    expect(onBack).toHaveBeenCalledOnce();
  });

  test('a first screen has no Back', () => {
    render(<MobileHeader title="funny" />);
    expect(screen.getByRole('heading', { name: 'funny' })).toBeInTheDocument();
    expect(screen.queryByTestId('mobile-header-back')).not.toBeInTheDocument();
  });

  test('no phone screen draws a header of its own', () => {
    const dir = join(__dirname, '../../components/mobile');
    const own = readdirSync(dir).filter(
      (file) =>
        file !== 'MobileHeader.tsx' && readFileSync(join(dir, file), 'utf8').includes('<header'),
    );
    expect(own).toEqual([]);
  });
});

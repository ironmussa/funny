import { act, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { TooltipCoverScope } from '@/components/ui/tooltip-cover';

function Stream() {
  const dock = useRef<HTMLDivElement>(null);
  const tip = (name: string) => (
    <Tooltip open>
      <TooltipTrigger>{name}</TooltipTrigger>
      <TooltipContent data-testid={`${name}-tip`}>{name}</TooltipContent>
    </Tooltip>
  );
  return (
    <div data-testid="scroller">
      <TooltipCoverScope cover={dock}>{tip('message')}</TooltipCoverScope>
      <div ref={dock} data-testid="dock">
        {tip('dock')}
      </div>
    </div>
  );
}

function placeAt(element: HTMLElement, top: number, height: number) {
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, top, 100, height));
}

function positionerOf(testId: string): HTMLElement {
  const positioner = screen.getByTestId(testId).parentElement;
  if (!positioner) throw new Error('the tooltip has no positioner');
  return positioner;
}

async function scroll() {
  await act(async () => {
    fireEvent.scroll(screen.getByTestId('scroller'));
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
}

afterEach(() => vi.restoreAllMocks());

describe('TooltipCoverScope', () => {
  test('a tooltip scrolled onto the dock passes behind it, and comes back', async () => {
    render(<Stream />);
    const positioner = positionerOf('message-tip');
    placeAt(screen.getByTestId('dock'), 500, 100);

    placeAt(positioner, 490, 30);
    await scroll();
    expect(positioner.style.clipPath).toContain('20px');

    placeAt(positioner, 400, 30);
    await scroll();
    expect(positioner.style.clipPath).toBe('');
  });

  test("the dock's own tooltips stay above it", async () => {
    render(<Stream />);
    const positioner = positionerOf('dock-tip');
    placeAt(screen.getByTestId('dock'), 500, 100);
    placeAt(positioner, 490, 30);
    await scroll();
    expect(positioner.style.clipPath).toBe('');
  });
});

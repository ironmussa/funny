/**
 * Opening a thread beside a board and closing it must not mount the board
 * again: a factory board with its Done column rebuilt each time took seconds.
 */
import { describe, expect, test } from 'bun:test';

import { render, screen } from '@testing-library/react';
import { useEffect } from 'react';

import { BoardOverlay } from '@/components/BoardOverlay';

describe('BoardOverlay', () => {
  test('keeps one board mounted when a thread opens beside it and closes', () => {
    let mounts = 0;
    function Board() {
      useEffect(() => {
        mounts += 1;
      }, []);
      return <div data-testid="board" />;
    }
    const overlay = (fillsWindow: boolean) => (
      <BoardOverlay mode="factory" view={Board} fillsWindow={fillsWindow} fallback={null} />
    );

    const { rerender } = render(overlay(true));
    expect(screen.getByTestId('factory-full-window')).toBeTruthy();

    rerender(overlay(false));
    expect(screen.getByTestId('factory-sidebar')).toBeTruthy();

    rerender(overlay(true));
    expect(screen.getByTestId('factory-full-window')).toBeTruthy();
    expect(mounts).toBe(1);
  });
});

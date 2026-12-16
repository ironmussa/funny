/**
 * Opening a thread beside a board and closing it must not mount the board
 * again: a factory board with its Done column rebuilt each time took seconds.
 */
import { describe, expect, test } from 'bun:test';

import { render, screen } from '@testing-library/react';
import { useEffect, useState } from 'react';

import { BoardOverlay, BoardOverlays } from '@/components/BoardOverlay';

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

  test('keeps each visited board mounted, hidden, when another view is shown', () => {
    const builds = { inbox: 0, kanban: 0, factory: 0 };
    const effects = { inbox: 0, kanban: 0, factory: 0 };
    const board = (id: keyof typeof builds) =>
      function Board() {
        // State survives a hidden board; effects do not run while it is hidden.
        useState(() => (builds[id] += 1));
        useEffect(() => {
          effects[id] += 1;
        }, []);
        return <div data-testid={`${id}-cards`} />;
      };
    const views = { inbox: board('inbox'), kanban: board('kanban'), factory: board('factory') };
    const overlays = (active: 'kanban' | 'factory' | null) => (
      <BoardOverlays active={active} fillsWindow views={views} fallback={null} />
    );

    const { rerender } = render(overlays(null));
    // Nothing is built before its first visit.
    expect(screen.queryByTestId('factory-cards')).toBeNull();

    rerender(overlays('factory'));
    rerender(overlays('kanban'));
    // The factory board is still in the page, hidden.
    expect(screen.getByTestId('factory-cards')).toBeTruthy();
    expect(screen.getByTestId('factory-full-window').closest('[style*="none"]')).not.toBeNull();

    rerender(overlays(null));
    rerender(overlays('factory'));
    expect(builds).toEqual({ inbox: 0, kanban: 1, factory: 1 });
    // Effects run again on each reveal (factory shown twice), never while hidden.
    expect(effects.factory).toBe(2);
    expect(screen.queryByTestId('inbox-cards')).toBeNull();
  });
});

import { describe, expect, test } from 'bun:test';

import { planDockRestore } from '@/components/dockview/use-keep-dock-widths';

describe('planDockRestore', () => {
  test('leaves the right pane at the window edge to absorb the difference', () => {
    // center | right
    expect(planDockRestore(1460, [{ id: 'right', left: 1460, right: 1857 }])).toEqual([]);
  });

  test('restores the docks between the center and the last column, left to right', () => {
    // center | files | browser | right
    const docks = [
      { id: 'right', left: 1500, right: 1800 },
      { id: 'browser', left: 1100, right: 1500 },
      { id: 'files', left: 900, right: 1100 },
    ];
    expect(planDockRestore(900, docks)).toEqual(['files', 'browser']);
  });

  test('skips every group of a split last column', () => {
    const docks = [
      { id: 'browser', left: 1000, right: 1400 },
      { id: 'right-top', left: 1400, right: 1800 },
      { id: 'right-bottom', left: 1400, right: 1800 },
    ];
    expect(planDockRestore(1000, docks)).toEqual(['browser']);
  });

  test('restores every dock when the center is the last column', () => {
    const docks = [
      { id: 'b', left: 500, right: 800 },
      { id: 'a', left: 200, right: 500 },
    ];
    expect(planDockRestore(1800, docks)).toEqual(['a', 'b']);
  });
});

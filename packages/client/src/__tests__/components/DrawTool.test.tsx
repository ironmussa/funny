import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const screenshot = mock(async (_sessionId: string): Promise<string | undefined> => 'UEFHRQ==');
mock.module('@/lib/browser-session-client', () => ({ browserSessionClient: { screenshot } }));

import { DrawTool } from '@/components/browser-panel/tools/DrawTool';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';

const pageRef = { current: document.createElement('div') };

function DrawToolHarness() {
  const tool = useBrowserPanelStore((s) => s.tool);
  return <DrawTool pageRef={pageRef} isActive={tool === 'draw'} />;
}

function drawStroke(from = 10, to = 60) {
  const surface = screen.getByTestId('browser-panel-draw-canvas');
  fireEvent.pointerDown(surface, { clientX: from, clientY: from, button: 0, pointerId: 1 });
  fireEvent.pointerMove(surface, { clientX: to, clientY: to, pointerId: 1 });
  fireEvent.pointerUp(surface, { clientX: to, clientY: to, pointerId: 1 });
}
const type = (note: string) =>
  fireEvent.change(screen.getByTestId('browser-panel-draw-note'), { target: { value: note } });
const save = () => fireEvent.click(screen.getByTestId('browser-panel-draw-save'));
const drawings = () => useBrowserPanelStore.getState().annotations.filter((a) => a.kind === 'draw');

describe('draw tool', () => {
  beforeEach(() => {
    useBrowserPanelStore.getState().reset();
    useBrowserPanelStore.setState({ tool: 'draw', sessionId: 's1' });
    screenshot.mockClear();
  });
  afterEach(cleanup);

  test('the note and Clear wait for a drawing, and a click alone draws none', () => {
    render(<DrawToolHarness />);
    const surface = screen.getByTestId('browser-panel-draw-canvas');
    fireEvent.pointerDown(surface, { clientX: 5, clientY: 5, button: 0, pointerId: 1 });
    fireEvent.pointerUp(surface, { clientX: 5, clientY: 5, pointerId: 1 });
    expect(drawings()).toEqual([]);
    expect(screen.queryByTestId('browser-panel-draw-note')).toBeNull();
    expect(screen.queryByTestId('browser-panel-draw-save')).toBeNull();
    expect(screen.getByTestId('browser-panel-draw-clear')).toHaveProperty('disabled', true);
  });

  test('strokes join one drawing until Save; the next stroke starts another', () => {
    render(<DrawToolHarness />);
    drawStroke();
    drawStroke();
    type('wrong color');
    save();
    expect(screen.queryByTestId('browser-panel-draw-note')).toBeNull();

    drawStroke();
    expect(screen.getByTestId('browser-panel-draw-note')).toHaveProperty('value', '');
    type('too big');
    fireEvent.keyDown(screen.getByTestId('browser-panel-draw-note'), {
      key: 'Enter',
      ctrlKey: true,
    });

    expect(drawings().map((d) => [d.note, d.strokes.length])).toEqual([
      ['wrong color', 2],
      ['too big', 1],
    ]);
    expect(useBrowserPanelStore.getState().tool).toBe('draw');
  });

  test('Clear removes only the drawing being made', () => {
    render(<DrawToolHarness />);
    drawStroke();
    type('keep');
    save();
    drawStroke();
    fireEvent.click(screen.getByTestId('browser-panel-draw-clear'));
    expect(drawings().map((d) => d.note)).toEqual(['keep']);
  });

  test('a number opens its drawing again, also from another tool', () => {
    render(<DrawToolHarness />);
    drawStroke();
    type('first');
    save();
    drawStroke();
    save();
    act(() => useBrowserPanelStore.getState().setTool('browse'));
    fireEvent.click(screen.getByTestId('browser-panel-drawing-1'));
    expect(screen.getByTestId('browser-panel-draw-note')).toHaveProperty('value', 'first');
    type('changed');
    save();
    expect(drawings().map((d) => d.note)).toEqual(['changed', '']);
  });

  test('another tool ends the drawing', () => {
    render(<DrawToolHarness />);
    drawStroke();
    act(() => useBrowserPanelStore.getState().setTool('browse'));
    act(() => useBrowserPanelStore.getState().setTool('draw'));
    drawStroke();
    expect(drawings()).toHaveLength(2);
  });

  test('keeps the page each drawing was made on, captured once', async () => {
    render(<DrawToolHarness />);
    drawStroke();
    drawStroke();
    await waitFor(() => expect(drawings()[0].page?.src).toBe('data:image/png;base64,UEFHRQ=='));
    expect(screenshot).toHaveBeenCalledTimes(1);
  });
});

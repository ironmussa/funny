/**
 * Panel input forwarding: keys carry `keyCode` (Chrome needs it for arrows,
 * Shift, Backspace…) and mouse events carry modifiers and held buttons.
 */

import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { fireEvent, render, screen } from '@testing-library/react';

const input = (() => vi.fn())();
mock.module('@/lib/browser-session-client', () => ({
  browserSessionClient: { input, heartbeat: vi.fn() },
}));
mock.module('@/components/browser-panel/BrowserSessionCanvas', () => ({
  BrowserSessionCanvas: ({ canvasRef }: { canvasRef: React.RefObject<HTMLCanvasElement> }) => (
    <canvas ref={canvasRef} />
  ),
}));

import { BrowserViewport } from '@/components/browser-panel/BrowserViewport';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';

describe('BrowserViewport input', () => {
  beforeEach(() => {
    input.mockClear();
    useBrowserPanelStore.getState().reset();
    useBrowserPanelStore.setState({ sessionId: 's1', tool: 'browse', sessionStatus: 'ready' });
  });

  test('Shift+ArrowLeft is sent with its key code and the Shift modifier', () => {
    render(<BrowserViewport />);
    fireEvent.keyDown(screen.getByTestId('browser-panel-overlay'), {
      key: 'ArrowLeft',
      code: 'ArrowLeft',
      keyCode: 37,
      shiftKey: true,
    });
    expect(input).toHaveBeenCalledWith('s1', {
      kind: 'keyDown',
      key: 'ArrowLeft',
      code: 'ArrowLeft',
      text: undefined,
      modifiers: 8,
      keyCode: 37,
      location: 0,
    });
  });

  test('mouse events carry modifiers, and moves carry the held buttons', () => {
    render(<BrowserViewport />);
    const overlay = screen.getByTestId('browser-panel-overlay');
    fireEvent.mouseDown(overlay, { button: 0, shiftKey: true });
    expect(input).toHaveBeenLastCalledWith(
      's1',
      expect.objectContaining({ kind: 'mouseDown', modifiers: 8 }),
    );
    fireEvent.mouseMove(overlay, { buttons: 1 });
    expect(input).toHaveBeenLastCalledWith(
      's1',
      expect.objectContaining({ kind: 'mouseMove', buttons: 1 }),
    );
  });

  test('Ctrl+V sends the text of the local clipboard, not the keystroke', () => {
    render(<BrowserViewport />);
    const overlay = screen.getByTestId('browser-panel-overlay');
    const ctrlV = { key: 'v', code: 'KeyV', keyCode: 86, ctrlKey: true };
    // Not prevented: otherwise this browser never fires `paste`.
    expect(fireEvent.keyDown(overlay, ctrlV)).toBe(true);
    fireEvent.paste(overlay, { clipboardData: { getData: () => 'línea 1\nlínea 2' } });
    fireEvent.keyUp(overlay, ctrlV);
    expect(input.mock.calls).toEqual([['s1', { kind: 'paste', text: 'línea 1\nlínea 2' }]]);
  });

  test('nothing is pasted while the agent drives the page', () => {
    useBrowserPanelStore.setState({ sessionThreadId: 't1', controller: 'agent' });
    render(<BrowserViewport />);
    fireEvent.paste(screen.getByTestId('browser-panel-overlay'), {
      clipboardData: { getData: () => 'secret' },
    });
    expect(input).not.toHaveBeenCalled();
  });

  test("keys typed into the remote page do not trigger funny's window shortcuts", () => {
    const shortcut = vi.fn();
    window.addEventListener('keydown', shortcut);
    try {
      render(<BrowserViewport />);
      const overlay = screen.getByTestId('browser-panel-overlay');
      expect(overlay).toHaveAttribute('data-keyboard-passthrough');
      fireEvent.keyDown(overlay, { key: '?', code: 'Slash', keyCode: 191, shiftKey: true });
      fireEvent.keyDown(overlay, { key: 'a', code: 'KeyA', keyCode: 65, ctrlKey: true });
      expect(shortcut).not.toHaveBeenCalled();
      expect(input).toHaveBeenLastCalledWith(
        's1',
        expect.objectContaining({ kind: 'keyDown', key: 'a', keyCode: 65, modifiers: 2 }),
      );
    } finally {
      window.removeEventListener('keydown', shortcut);
    }
  });
});

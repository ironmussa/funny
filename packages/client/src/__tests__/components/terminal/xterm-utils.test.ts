import { describe, test, expect, vi } from 'bun:test';

import { mocked } from '@funny/test-kit';
import type { Terminal } from '@xterm/xterm';

/** Shadow a prototype getter on one element (bun's spyOn does not support accessors). */
function stubGetter(target: HTMLElement, key: string, value: unknown): void {
  Object.defineProperty(target, key, { get: () => value, configurable: true });
}

// xterm-utils eagerly imports the real xterm bundle at module load on non-Tauri
// (`if (!isTauri) getXtermModules()`). Flag Tauri before importing so the unit
// under test loads without pulling in the WebGL/canvas bundle under jsdom.
Object.assign(window, { __TAURI_INTERNALS__: {} });
const {
  applyTerminalFontFamily,
  flushPausedRender,
  loadedFamilyOf,
  refitAndRepaintVisibleTerminal,
  repaintVisibleTerminal,
  writeAndRepaintTerminal,
} = await import('@/components/terminal/xterm-utils');

/**
 * Minimal stand-in for an xterm Terminal that exposes just the private render
 * service surface flushPausedRender reaches into. `_handleIntersectionChange`
 * records its calls so we can assert the un-pause path fires.
 */
function makeFakeTerminal({
  paused,
  withInternals = true,
}: {
  paused: boolean;
  withInternals?: boolean;
}) {
  const calls: Array<{ isIntersecting: boolean; intersectionRatio: number }> = [];
  const renderService = {
    _isPaused: paused,
    _handleIntersectionChange: (e: { isIntersecting: boolean; intersectionRatio: number }) => {
      calls.push(e);
      renderService._isPaused = !e.isIntersecting;
    },
  };
  const terminal = withInternals ? { _core: { _renderService: renderService } } : {};
  return {
    // SAFETY: the utils under test touch only rows, refresh, write and the private render service.
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- test stub with partial shape
    terminal: {
      ...terminal,
      rows: 24,
      refresh: vi.fn(),
      write: vi.fn(),
    } as unknown as Terminal & { refresh: ReturnType<typeof vi.fn> },
    calls,
    renderService,
  };
}

describe('flushPausedRender', () => {
  test('un-pauses a stuck (paused) renderer by driving the intersection handler', () => {
    const { terminal, calls, renderService } = makeFakeTerminal({ paused: true });
    flushPausedRender(terminal);
    expect(calls).toEqual([{ isIntersecting: true, intersectionRatio: 1 }]);
    expect(renderService._isPaused).toBe(false);
  });

  test('is a no-op when the renderer is not paused (avoids per-write thrash)', () => {
    const { terminal, calls } = makeFakeTerminal({ paused: false });
    flushPausedRender(terminal);
    expect(calls).toEqual([]);
  });

  test('degrades to a silent no-op when xterm internals are absent', () => {
    const { terminal } = makeFakeTerminal({ paused: true, withInternals: false });
    expect(() => flushPausedRender(terminal)).not.toThrow();
  });
});

describe('repaintVisibleTerminal', () => {
  test('un-pauses before refreshing a visible terminal', () => {
    const { terminal, calls } = makeFakeTerminal({ paused: true });
    const container = document.createElement('div');
    stubGetter(container, 'offsetParent', document.body);

    repaintVisibleTerminal(terminal, container);

    expect(calls).toEqual([{ isIntersecting: true, intersectionRatio: 1 }]);
    expect(terminal.refresh).toHaveBeenCalledWith(0, 23);
  });

  test('refreshes without forcing intersection when the terminal is hidden', () => {
    const { terminal, calls } = makeFakeTerminal({ paused: true });
    const container = document.createElement('div');
    stubGetter(container, 'offsetParent', null);

    repaintVisibleTerminal(terminal, container);

    expect(calls).toEqual([]);
    expect(terminal.refresh).toHaveBeenCalledWith(0, 23);
  });
});

describe('writeAndRepaintTerminal', () => {
  test('repaints only after xterm finishes processing the written chunk', () => {
    const { terminal, calls } = makeFakeTerminal({ paused: true });
    const container = document.createElement('div');
    stubGetter(container, 'offsetParent', document.body);

    let writeCallback: (() => void) | undefined;
    mocked(terminal.write).mockImplementation((_data, callback) => {
      writeCallback = callback;
    });

    writeAndRepaintTerminal(terminal, 'restored output', container);

    expect(terminal.write).toHaveBeenCalledWith('restored output', expect.any(Function));
    expect(terminal.refresh).not.toHaveBeenCalled();

    writeCallback?.();

    expect(calls).toEqual([{ isIntersecting: true, intersectionRatio: 1 }]);
    expect(terminal.refresh).toHaveBeenCalledWith(0, 23);
  });
});

describe('refitAndRepaintVisibleTerminal', () => {
  test('refits and repaints after a collapsed terminal becomes visible', () => {
    const { terminal, calls } = makeFakeTerminal({ paused: true });
    const fitAddon = { fit: vi.fn() };
    const container = document.createElement('div');
    stubGetter(container, 'offsetParent', document.body);
    stubGetter(container, 'clientHeight', 240);

    refitAndRepaintVisibleTerminal(terminal, fitAddon, container);

    expect(fitAddon.fit).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([{ isIntersecting: true, intersectionRatio: 1 }]);
    expect(terminal.refresh).toHaveBeenCalledWith(0, 23);
  });

  test('does nothing while the terminal is still collapsed', () => {
    const { terminal, calls } = makeFakeTerminal({ paused: true });
    const fitAddon = { fit: vi.fn() };
    const container = document.createElement('div');
    stubGetter(container, 'offsetParent', null);
    stubGetter(container, 'clientHeight', 0);

    refitAndRepaintVisibleTerminal(terminal, fitAddon, container);

    expect(fitAddon.fit).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(terminal.refresh).not.toHaveBeenCalled();
  });
});

describe('terminal font', () => {
  function fakeFontTarget(fontFamily: string) {
    const families: string[] = [];
    const options = {
      get fontFamily() {
        return families.at(-1) ?? fontFamily;
      },
      set fontFamily(value: string) {
        families.push(value);
      },
    };
    return { terminal: { options, clearTextureAtlas: vi.fn() }, families };
  }

  test('applying the same family still makes xterm measure again', () => {
    const family = "'Fira Code Variable', monospace";
    const { terminal, families } = fakeFontTarget(family);
    const fitAddon = { fit: vi.fn() };
    applyTerminalFontFamily(terminal, fitAddon, family);
    // A different value first, so xterm sees two changes and measures the loaded font.
    expect(families).toEqual(['monospace', family]);
    expect(terminal.clearTextureAtlas).toHaveBeenCalledTimes(1);
    expect(fitAddon.fit).toHaveBeenCalledTimes(1);
  });

  test('a new family is applied once', () => {
    const { terminal, families } = fakeFontTarget('monospace');
    applyTerminalFontFamily(terminal, { fit: vi.fn() }, '"MesloLGS NF", monospace');
    expect(families).toEqual(['"MesloLGS NF", monospace']);
  });

  test('only a load of one of the stack families concerns the terminal', () => {
    const stack = `"MesloLGS NF", 'Fira Code Variable', monospace`;
    expect(loadedFamilyOf(stack, [{ family: 'Fira Code Variable' }])).toBe(true);
    expect(loadedFamilyOf(stack, [{ family: '"MesloLGS NF"' }])).toBe(true);
    expect(loadedFamilyOf(stack, [{ family: 'Inter Variable' }])).toBe(false);
  });
});

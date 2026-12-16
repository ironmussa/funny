import { describe, expect, test } from 'bun:test';

import { IPC_CHANNELS } from '../ipc-channels.js';
import {
  registerDesktopIpcHandlers,
  type IpcHandlerResult,
  type IpcMainLike,
} from '../ipc-handlers.js';
import {
  extractInstanceIdFromArgv,
  isAuthorizedClientSender,
  isAuthorizedRecoverySender,
  isPermissionAllowed,
  shouldOpenExternally,
  type IpcEventLike,
} from '../security.js';
import { DEFAULT_DESKTOP_SETTINGS } from '../settings.js';
import { buildMainWindowOptions, TITLE_BAR_HEIGHT } from '../window-options.js';

function createFakeIpcMain() {
  const handlers = new Map<string, (event: IpcEventLike, ...args: unknown[]) => IpcHandlerResult>();
  const ipcMain: IpcMainLike = {
    handle(channel, listener) {
      handlers.set(channel, listener);
    },
    removeHandler(channel) {
      handlers.delete(channel);
    },
  };
  return { ipcMain, handlers };
}

describe('security guards', () => {
  const allowedOrigin = 'http://127.0.0.1:3001';
  const clientWc = { id: 1 };
  const tabWc = { id: 2 };

  test('authorizes IPC only from the client window on the configured origin', () => {
    expect(
      isAuthorizedClientSender(
        { sender: clientWc, senderFrame: { url: 'http://127.0.0.1:3001/threads/1' } },
        clientWc,
        allowedOrigin,
      ),
    ).toBe(true);

    // Embedded tab must be refused even if it navigates to the same origin.
    expect(
      isAuthorizedClientSender(
        { sender: tabWc, senderFrame: { url: 'http://127.0.0.1:3001/' } },
        clientWc,
        allowedOrigin,
      ),
    ).toBe(false);

    // Client window navigated to another origin must be refused.
    expect(
      isAuthorizedClientSender(
        { sender: clientWc, senderFrame: { url: 'https://evil.example.com/' } },
        clientWc,
        allowedOrigin,
      ),
    ).toBe(false);

    // Missing senderFrame is refused.
    expect(
      isAuthorizedClientSender({ sender: clientWc, senderFrame: null }, clientWc, allowedOrigin),
    ).toBe(false);
  });

  test('authorizes recovery IPC on data:text/html only when recovery is active', () => {
    const recoveryEvent: IpcEventLike = {
      sender: clientWc,
      senderFrame: { url: 'data:text/html;charset=utf-8,<h1>Error</h1>' },
    };
    expect(isAuthorizedRecoverySender(recoveryEvent, clientWc, allowedOrigin, true)).toBe(true);
    expect(isAuthorizedRecoverySender(recoveryEvent, clientWc, allowedOrigin, false)).toBe(false);
    expect(
      isAuthorizedRecoverySender(
        { sender: tabWc, senderFrame: recoveryEvent.senderFrame },
        clientWc,
        allowedOrigin,
        true,
      ),
    ).toBe(false);
  });

  test('redirects external http/https links and keeps same-origin navigation inside funny', () => {
    expect(shouldOpenExternally('https://github.com/ironmussa/funny', allowedOrigin)).toBe(true);
    expect(shouldOpenExternally('http://127.0.0.1:3001/settings', allowedOrigin)).toBe(false);
    expect(shouldOpenExternally('file:///etc/passwd', allowedOrigin)).toBe(false);
    expect(shouldOpenExternally('javascript:alert(1)', allowedOrigin)).toBe(false);
  });

  test('grants only safe client UI permissions to the client origin', () => {
    expect(
      isPermissionAllowed('local-fonts', 'http://127.0.0.1:3001/settings', allowedOrigin),
    ).toBe(true);
    expect(
      isPermissionAllowed('clipboard-sanitized-write', 'http://127.0.0.1:3001/', allowedOrigin),
    ).toBe(true);
    expect(isPermissionAllowed('clipboard-read', 'http://127.0.0.1:3001/', allowedOrigin)).toBe(
      true,
    );
    expect(isPermissionAllowed('notifications', 'http://127.0.0.1:3001/', allowedOrigin)).toBe(
      true,
    );
    expect(isPermissionAllowed('local-fonts', 'https://example.com/', allowedOrigin)).toBe(false);
    expect(
      isPermissionAllowed('clipboard-sanitized-write', 'https://example.com/', allowedOrigin),
    ).toBe(false);
    expect(isPermissionAllowed('geolocation', 'http://127.0.0.1:3001/', allowedOrigin)).toBe(false);
    expect(isPermissionAllowed('media', 'http://127.0.0.1:3001/', allowedOrigin)).toBe(false);
  });

  test('grants the microphone, never the camera, to the client origin', () => {
    const origin = 'http://127.0.0.1:3001/';
    expect(isPermissionAllowed('media', origin, allowedOrigin, { mediaTypes: ['audio'] })).toBe(
      true,
    );
    expect(isPermissionAllowed('media', origin, allowedOrigin, { mediaTypes: ['video'] })).toBe(
      false,
    );
    expect(
      isPermissionAllowed('media', origin, allowedOrigin, { mediaTypes: ['audio', 'video'] }),
    ).toBe(false);
    expect(isPermissionAllowed('media', origin, allowedOrigin, { mediaTypes: [] })).toBe(false);
    expect(
      isPermissionAllowed('media', 'https://example.com/', allowedOrigin, {
        mediaTypes: ['audio'],
      }),
    ).toBe(false);
  });

  test('extracts instance id from preload argv', () => {
    expect(extractInstanceIdFromArgv(['electron', '--funny-instance-id=abc-123'])).toBe('abc-123');
    expect(extractInstanceIdFromArgv(['electron'])).toBe('');
  });
});

describe('IPC handler enforcement', () => {
  test('refuses IPC messages from an embedded browser tab and accepts client window', async () => {
    const { ipcMain, handlers } = createFakeIpcMain();
    const clientWc = { id: 1 };
    const tabWc = { id: 2 };
    let restarted = false;

    const dispose = registerDesktopIpcHandlers({
      ipcMain,
      getClientWebContents: () => clientWc,
      getAllowedOrigin: () => 'http://127.0.0.1:3001',
      isRecoveryActive: () => true,
      getSettings: () => DEFAULT_DESKTOP_SETTINGS,
      updateSettings: () => ({ ok: true, settings: DEFAULT_DESKTOP_SETTINGS }),
      getRecoveryState: () => null,
      restartServer: async () => {
        restarted = true;
      },
    });

    const getSettings = handlers.get(IPC_CHANNELS.SETTINGS_GET)!;
    expect(
      getSettings({ sender: clientWc, senderFrame: { url: 'http://127.0.0.1:3001/' } }),
    ).toEqual(DEFAULT_DESKTOP_SETTINGS);

    expect(() =>
      getSettings({ sender: tabWc, senderFrame: { url: 'http://127.0.0.1:3001/' } }),
    ).toThrow('Unauthorized IPC sender');

    expect(() =>
      getSettings({ sender: clientWc, senderFrame: { url: 'https://untrusted.example/' } }),
    ).toThrow('Unauthorized IPC sender');

    const restart = handlers.get(IPC_CHANNELS.SERVER_RESTART)!;
    await restart({
      sender: clientWc,
      senderFrame: { url: 'data:text/html;charset=utf-8,recovery' },
    });
    expect(restarted).toBe(true);

    dispose();
    expect(handlers.size).toBe(0);
  });

  test('validates targetId and bounds rectangles on browser IPC channels', async () => {
    const { ipcMain, handlers } = createFakeIpcMain();
    const clientWc = { id: 1 };
    const calls: Array<{ targetId: string; rect: unknown }> = [];
    const validEvent = { sender: clientWc, senderFrame: { url: 'http://127.0.0.1:3001/' } };

    registerDesktopIpcHandlers({
      ipcMain,
      getClientWebContents: () => clientWc,
      getAllowedOrigin: () => 'http://127.0.0.1:3001',
      isRecoveryActive: () => false,
      getSettings: () => DEFAULT_DESKTOP_SETTINGS,
      updateSettings: () => ({ ok: true, settings: DEFAULT_DESKTOP_SETTINGS }),
      getRecoveryState: () => null,
      restartServer: async () => {},
      setBrowserBounds: async (targetId, rect) => {
        calls.push({ targetId, rect });
      },
      captureBrowserStill: async (targetId) => `data:image/png;base64,${targetId}`,
    });

    const setBounds = handlers.get(IPC_CHANNELS.BROWSER_SET_BOUNDS)!;
    const captureStill = handlers.get(IPC_CHANNELS.BROWSER_CAPTURE_STILL)!;

    await setBounds(validEvent, 'TAB1', { x: 10, y: 20, width: 500, height: 400 });
    await setBounds(validEvent, 'TAB1', null);
    expect(calls).toEqual([
      { targetId: 'TAB1', rect: { x: 10, y: 20, width: 500, height: 400 } },
      { targetId: 'TAB1', rect: null },
    ]);

    expect(await captureStill(validEvent, 'TAB1')).toBe('data:image/png;base64,TAB1');
    await expect(setBounds(validEvent, '', { x: 0, y: 0, width: 10, height: 10 })).rejects.toThrow(
      'Invalid browser target id',
    );
    await expect(
      setBounds(validEvent, 'TAB1', { x: 0, y: 0, width: -5, height: 10 }),
    ).rejects.toThrow('Invalid browser bounds rectangle');
    await expect(captureStill(validEvent, '')).rejects.toThrow('Invalid browser target id');
  });

  test('zooms an embedded tab only from the client window, within 25%–100%', async () => {
    const { ipcMain, handlers } = createFakeIpcMain();
    const clientWc = { id: 1 };
    const zooms: { targetId: string; factor: number }[] = [];
    registerDesktopIpcHandlers({
      ipcMain,
      getClientWebContents: () => clientWc,
      getAllowedOrigin: () => 'http://127.0.0.1:3001',
      isRecoveryActive: () => false,
      getSettings: () => DEFAULT_DESKTOP_SETTINGS,
      updateSettings: () => ({ ok: true, settings: DEFAULT_DESKTOP_SETTINGS }),
      getRecoveryState: () => null,
      restartServer: async () => {},
      setBrowserZoom: async (targetId, factor) => {
        zooms.push({ targetId, factor });
      },
    });
    const setZoom = handlers.get(IPC_CHANNELS.BROWSER_SET_ZOOM)!;
    const validEvent = { sender: clientWc, senderFrame: { url: 'http://127.0.0.1:3001/' } };

    await setZoom(validEvent, 'TAB1', 0.5);
    expect(zooms).toEqual([{ targetId: 'TAB1', factor: 0.5 }]);
    for (const bad of [0, 0.1, 1.5, Number.NaN, '0.5']) {
      await expect(setZoom(validEvent, 'TAB1', bad)).rejects.toThrow('Invalid browser zoom factor');
    }
    await expect(setZoom(validEvent, '', 0.5)).rejects.toThrow('Invalid browser target id');
    const otherWindow = { sender: { id: 2 }, senderFrame: { url: 'http://127.0.0.1:3001/' } };
    await expect(setZoom(otherWindow, 'TAB1', 0.5)).rejects.toThrow('Unauthorized IPC sender');
    expect(zooms).toHaveLength(1);
  });

  test('paints the window controls only with CSS colors from the client window', () => {
    const { ipcMain, handlers } = createFakeIpcMain();
    const clientWc = { id: 1 };
    const tabWc = { id: 2 };
    const painted: unknown[] = [];
    registerDesktopIpcHandlers({
      ipcMain,
      getClientWebContents: () => clientWc,
      getAllowedOrigin: () => 'http://127.0.0.1:3001',
      isRecoveryActive: () => false,
      getSettings: () => DEFAULT_DESKTOP_SETTINGS,
      updateSettings: () => ({ ok: true, settings: DEFAULT_DESKTOP_SETTINGS }),
      getRecoveryState: () => null,
      restartServer: async () => {},
      setTitleBarColors: (colors) => painted.push(colors),
    });
    const setColors = handlers.get(IPC_CHANNELS.WINDOW_SET_TITLE_BAR_COLORS)!;
    const frame = { url: 'http://127.0.0.1:3001/' };

    setColors(
      { sender: clientWc, senderFrame: frame },
      {
        color: 'rgb(10, 10, 10)',
        symbolColor: '#e5e5e5',
      },
    );
    expect(painted).toEqual([{ color: 'rgb(10, 10, 10)', symbolColor: '#e5e5e5' }]);

    expect(() =>
      setColors(
        { sender: clientWc, senderFrame: frame },
        {
          color: 'url(javascript:alert(1))',
          symbolColor: '#fff',
        },
      ),
    ).toThrow('Invalid title bar colors');
    expect(() =>
      setColors({ sender: tabWc, senderFrame: frame }, { color: '#000', symbolColor: '#fff' }),
    ).toThrow('Unauthorized IPC sender');
    expect(painted).toHaveLength(1);
  });
});

describe('main window hardening options', () => {
  test('enables contextIsolation and sandbox, and disables nodeIntegration', () => {
    const opts = buildMainWindowOptions({
      instanceId: 'inst-1',
      preloadPath: '/app/dist/preload.cjs',
      getAllowedOrigin: () => 'http://127.0.0.1:3001',
    });
    expect(opts.webPreferences?.contextIsolation).toBe(true);
    expect(opts.webPreferences?.nodeIntegration).toBe(false);
    expect(opts.webPreferences?.sandbox).toBe(true);
    expect(opts.webPreferences?.additionalArguments).toContain('--funny-instance-id=inst-1');
  });

  test('hides the system title bar and draws the window controls over the page', () => {
    const opts = buildMainWindowOptions({
      instanceId: 'inst-1',
      preloadPath: '/app/dist/preload.cjs',
      getAllowedOrigin: () => 'http://127.0.0.1:3001',
    });
    expect(opts.titleBarStyle).toBe('hidden');
    expect(opts.titleBarOverlay).toMatchObject({ height: TITLE_BAR_HEIGHT });
  });
});

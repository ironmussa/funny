import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { app, ipcMain, type BrowserWindow } from 'electron';

import { clearLegacyDefaultProfileOnce } from './embedded-browser/legacy-profile.js';
import { EmbeddedTabManager } from './embedded-browser/tab-manager.js';
import { IPC_CHANNELS } from './ipc-channels.js';
import { registerDesktopIpcHandlers } from './ipc-handlers.js';
import { DesktopProcessManager, resolveServerBinaryPath } from './process-manager.js';
import { ServerRecoveryController } from './recovery.js';
import { CdpRelayServer } from './relay/cdp-relay.js';
import { DEFAULT_PROFILE_KEY } from './relay/types.js';
import {
  loadDesktopSettings,
  relayDescriptorDirs,
  resolveDataDir,
  resolveTargetOrigin,
  saveDesktopSettings,
} from './settings.js';
import { TITLE_BAR_HEIGHT } from './window-options.js';
import { MainWindowRecovery } from './window-recovery.js';
import { createMainWindow } from './window.js';
const desktopLog = {
  warn(msg: string, data?: { path?: string; error?: string }) {
    if (data) console.warn(`[desktop] ${msg}`, data);
    else console.warn(`[desktop] ${msg}`);
  },
};

const CURRENT_DIR = dirname(fileURLToPath(import.meta.url));
const APP_DIR = resolve(CURRENT_DIR, '..');

// Keep offscreen embedded tabs painting so background agent screenshots never stall.
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

// fallow-ignore-next-line complexity
async function bootstrap(): Promise<void> {
  const instanceId = randomUUID();
  const dataDir = resolveDataDir();
  let settings = loadDesktopSettings(dataDir);
  let targetOrigin = resolveTargetOrigin(settings);
  let mainWindow: BrowserWindow | null = null;
  let recoveryController: ServerRecoveryController | null = null;
  let processManager: DesktopProcessManager | null = null;
  let tabManager: EmbeddedTabManager | null = null;
  let relayServer: CdpRelayServer | null = null;

  await app.whenReady();

  mainWindow = createMainWindow({
    instanceId,
    preloadPath: join(CURRENT_DIR, 'preload.cjs'),
    getAllowedOrigin: () => targetOrigin,
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  const windowContents = mainWindow.webContents;
  const windowRecovery = new MainWindowRecovery({
    getAllowedOrigin: () => targetOrigin,
    currentUrl: () => (windowContents.isDestroyed() ? '' : windowContents.getURL()),
    load: async (url) => {
      if (!windowContents.isDestroyed()) await windowContents.loadURL(url);
    },
    parkEmbeddedTabs: () => tabManager?.parkAllTabs(),
    log: (message) => desktopLog.warn(message),
  });
  windowContents.on('did-start-navigation', (details) =>
    windowRecovery.navigationStarted(details.url, details.isMainFrame, details.isSameDocument),
  );
  windowContents.on('did-fail-load', (_event, code, description, url, isMainFrame) =>
    windowRecovery.loadFailed(code, description, url, isMainFrame),
  );
  windowContents.on('render-process-gone', (_event, details) =>
    windowRecovery.rendererGone(details.reason, details.exitCode),
  );

  let relayEndpoint: string | undefined;
  if (settings.embeddedBrowserEnabled) {
    tabManager = new EmbeddedTabManager({
      window: mainWindow,
      onTabCreated: (tab) => relayServer?.announceTab(tab),
      onTabClosed: (targetId, profileKey) => relayServer?.notifyTabDestroyed(targetId, profileKey),
      onDownloadEvent: (profileKey, method, params) =>
        relayServer?.broadcastDownloadEvent(profileKey, method, params),
      onUserInput: (targetId) => {
        if (!windowContents.isDestroyed()) {
          windowContents.send(IPC_CHANNELS.BROWSER_USER_INPUT, targetId);
        }
      },
    });
    const manager = tabManager;
    await clearLegacyDefaultProfileOnce({
      dataDir,
      clearDefaultProfile: () => manager.clearProfile(DEFAULT_PROFILE_KEY),
    }).catch((error: Error) => {
      // No marker is written, so the next start tries again.
      desktopLog.warn('could not clear the legacy shared browser profile', {
        error: error.message,
      });
    });
    const descriptorDirs = relayDescriptorDirs(dataDir);
    if (descriptorDirs.warning) desktopLog.warn(descriptorDirs.warning);
    relayServer = new CdpRelayServer({
      instanceId,
      adapter: tabManager,
      dataDir,
      extraDescriptorDirs: descriptorDirs.dirs.slice(1),
    });
    const descriptor = await relayServer.start();
    relayEndpoint = descriptor.endpoint;
  }

  const disposeIpc = registerDesktopIpcHandlers({
    ipcMain,
    getClientWebContents: () => mainWindow?.webContents ?? null,
    getAllowedOrigin: () => targetOrigin,
    isRecoveryActive: () => recoveryController?.isRecoveryActive() ?? false,
    getSettings: () => settings,
    updateSettings: (patch) => {
      const result = saveDesktopSettings(dataDir, patch);
      if (result.ok) {
        settings = result.settings;
        targetOrigin = resolveTargetOrigin(settings);
      }
      return result;
    },
    getRecoveryState: () => recoveryController?.getRecoveryState() ?? null,
    restartServer: async () => {
      if (recoveryController) {
        await recoveryController.restart();
      } else if (mainWindow) {
        await mainWindow.loadURL(targetOrigin);
      }
    },
    setBrowserBounds: async (targetId, rect) => {
      tabManager?.setTabBounds(targetId, rect);
    },
    captureBrowserStill: async (targetId) => {
      return tabManager ? tabManager.captureStill(targetId) : null;
    },
    setBrowserZoom: async (targetId, factor) => {
      tabManager?.setTabZoom(targetId, factor);
    },
    setTitleBarColors: (colors) => {
      mainWindow?.setTitleBarOverlay({ ...colors, height: TITLE_BAR_HEIGHT });
    },
  });

  let quitting = false;
  app.on('before-quit', (event) => {
    if (quitting) return;
    quitting = true;
    event.preventDefault();
    void (async () => {
      tabManager?.dispose();
      await relayServer?.close().catch(() => {});
      await processManager?.stop().catch(() => {});
      disposeIpc();
      app.quit();
    })();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  if (settings.serverMode === 'remote') {
    await mainWindow.loadURL(targetOrigin);
    return;
  }

  const devOrigin = process.env.FUNNY_DESKTOP_DEV_URL?.trim();
  if (devOrigin) {
    targetOrigin = new URL(devOrigin).origin;
    await mainWindow.loadURL(targetOrigin);
    return;
  }

  const binaryPath = resolveServerBinaryPath({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appDir: APP_DIR,
  });

  const extraRunnerEnv: NodeJS.ProcessEnv = relayEndpoint
    ? {
        FUNNY_DESKTOP_RELAY: relayEndpoint,
        FUNNY_DESKTOP_INSTANCE: instanceId,
      }
    : {};

  processManager = new DesktopProcessManager({
    binaryPath,
    dataDir,
    port: settings.localServerPort,
    startLocalRunner: settings.startLocalRunner,
    extraRunnerEnv,
  });

  recoveryController = new ServerRecoveryController({
    port: settings.localServerPort,
    targetOrigin,
    startServer: (hooks) => processManager!.start(hooks),
    stopServer: () => processManager!.stop(),
    loadUrl: async (url) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        await mainWindow.loadURL(url);
      }
    },
  });

  await recoveryController.start();
}

void bootstrap();

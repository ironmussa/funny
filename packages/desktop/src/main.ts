import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { app, ipcMain, type BrowserWindow } from 'electron';

import { registerDesktopIpcHandlers } from './ipc-handlers.js';
import { DesktopProcessManager, resolveServerBinaryPath } from './process-manager.js';
import { ServerRecoveryController } from './recovery.js';
import {
  loadDesktopSettings,
  resolveDataDir,
  resolveTargetOrigin,
  saveDesktopSettings,
} from './settings.js';
import { createMainWindow } from './window.js';

const CURRENT_DIR = dirname(fileURLToPath(import.meta.url));
const APP_DIR = resolve(CURRENT_DIR, '..');

async function bootstrap(): Promise<void> {
  const instanceId = randomUUID();
  const dataDir = resolveDataDir();
  let settings = loadDesktopSettings(dataDir);
  let targetOrigin = resolveTargetOrigin(settings);
  let mainWindow: BrowserWindow | null = null;
  let recoveryController: ServerRecoveryController | null = null;
  let processManager: DesktopProcessManager | null = null;

  await app.whenReady();

  mainWindow = createMainWindow({
    instanceId,
    preloadPath: join(CURRENT_DIR, 'preload.cjs'),
    getAllowedOrigin: () => targetOrigin,
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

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
  });

  let quitting = false;
  app.on('before-quit', (event) => {
    if (quitting || !processManager) return;
    quitting = true;
    event.preventDefault();
    void processManager.stop().finally(() => {
      disposeIpc();
      app.quit();
    });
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

  processManager = new DesktopProcessManager({
    binaryPath,
    dataDir,
    port: settings.localServerPort,
    startLocalRunner: settings.startLocalRunner,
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

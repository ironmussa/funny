import { contextBridge, ipcRenderer } from 'electron';

import {
  IPC_CHANNELS,
  type BrowserBoundsRect,
  type DesktopSettings,
  type DesktopSettingsPatch,
  type DesktopSettingsUpdateResponse,
  type FunnyDesktopApi,
  type ServerRecoveryState,
} from './ipc-channels.js';
import { extractInstanceIdFromArgv } from './security.js';

const instanceId = extractInstanceIdFromArgv(process.argv);

const funnyDesktop: FunnyDesktopApi = {
  instanceId,
  settings: {
    get: (): Promise<DesktopSettings> => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET),
    update: (patch: DesktopSettingsPatch): Promise<DesktopSettingsUpdateResponse> =>
      ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_UPDATE, patch),
  },
  server: {
    getRecoveryState: (): Promise<ServerRecoveryState | null> =>
      ipcRenderer.invoke(IPC_CHANNELS.SERVER_GET_RECOVERY),
    restart: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.SERVER_RESTART),
  },
  browser: {
    setBounds: (targetId: string, rect: BrowserBoundsRect | null): Promise<void> =>
      ipcRenderer.invoke(IPC_CHANNELS.BROWSER_SET_BOUNDS, targetId, rect),
    captureStill: (targetId: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC_CHANNELS.BROWSER_CAPTURE_STILL, targetId),
  },
};

contextBridge.exposeInMainWorld('funnyDesktop', funnyDesktop);

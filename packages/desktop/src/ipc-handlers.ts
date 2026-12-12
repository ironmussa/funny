import { z } from 'zod';

import {
  IPC_CHANNELS,
  type BrowserBoundsRect,
  type DesktopSettings,
  type DesktopSettingsPatch,
  type DesktopSettingsUpdateResponse,
  type ServerRecoveryState,
} from './ipc-channels.js';
import {
  isAuthorizedClientSender,
  isAuthorizedRecoverySender,
  type IpcEventLike,
  type WebContentsLike,
} from './security.js';

const desktopSettingsPatchSchema = z
  .object({
    serverMode: z.enum(['local', 'remote']).optional(),
    remoteServerUrl: z.string().nullable().optional(),
    localServerPort: z.number().optional(),
    startLocalRunner: z.boolean().optional(),
    embeddedBrowserEnabled: z.boolean().optional(),
  })
  .strict();

const browserBoundsRectSchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().nonnegative(),
    height: z.number().finite().nonnegative(),
  })
  .strict();

export type IpcHandlerResult =
  | DesktopSettings
  | DesktopSettingsUpdateResponse
  | ServerRecoveryState
  | string
  | null
  | void
  | Promise<string | null | void>;

export interface IpcMainLike {
  handle(
    channel: string,
    listener: (event: IpcEventLike, ...args: unknown[]) => IpcHandlerResult,
  ): void;
  removeHandler(channel: string): void;
}

export interface DesktopIpcDeps {
  ipcMain: IpcMainLike;
  getClientWebContents: () => WebContentsLike | null;
  getAllowedOrigin: () => string;
  isRecoveryActive: () => boolean;
  getSettings: () => DesktopSettings;
  updateSettings: (patch: DesktopSettingsPatch) => DesktopSettingsUpdateResponse;
  getRecoveryState: () => ServerRecoveryState | null;
  restartServer: () => Promise<void>;
  setBrowserBounds?: (targetId: string, rect: BrowserBoundsRect | null) => Promise<void>;
  captureBrowserStill?: (targetId: string) => Promise<string | null>;
}

function assertClientSender(event: IpcEventLike, deps: DesktopIpcDeps): void {
  if (!isAuthorizedClientSender(event, deps.getClientWebContents(), deps.getAllowedOrigin())) {
    throw new Error('Unauthorized IPC sender');
  }
}

function assertRecoverySender(event: IpcEventLike, deps: DesktopIpcDeps): void {
  if (
    !isAuthorizedRecoverySender(
      event,
      deps.getClientWebContents(),
      deps.getAllowedOrigin(),
      deps.isRecoveryActive(),
    )
  ) {
    throw new Error('Unauthorized IPC sender');
  }
}

export function registerDesktopIpcHandlers(deps: DesktopIpcDeps): () => void {
  const { ipcMain } = deps;

  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET, (event) => {
    assertClientSender(event, deps);
    return deps.getSettings();
  });

  ipcMain.handle(IPC_CHANNELS.SETTINGS_UPDATE, (event, rawPatch) => {
    assertClientSender(event, deps);
    const parsed = desktopSettingsPatchSchema.safeParse(rawPatch ?? {});
    if (!parsed.success) {
      return { ok: false, error: 'Invalid settings update payload.' };
    }
    return deps.updateSettings(parsed.data);
  });

  ipcMain.handle(IPC_CHANNELS.SERVER_GET_RECOVERY, (event) => {
    assertRecoverySender(event, deps);
    return deps.getRecoveryState();
  });

  ipcMain.handle(IPC_CHANNELS.SERVER_RESTART, async (event) => {
    assertRecoverySender(event, deps);
    await deps.restartServer();
  });

  ipcMain.handle(IPC_CHANNELS.BROWSER_SET_BOUNDS, async (event, targetId, rawRect) => {
    assertClientSender(event, deps);
    if (!deps.setBrowserBounds) return;
    if (rawRect === null || rawRect === undefined) {
      await deps.setBrowserBounds(String(targetId), null);
      return;
    }
    const parsed = browserBoundsRectSchema.safeParse(rawRect);
    if (!parsed.success) {
      throw new Error('Invalid browser bounds rectangle');
    }
    await deps.setBrowserBounds(String(targetId), parsed.data);
  });

  ipcMain.handle(IPC_CHANNELS.BROWSER_CAPTURE_STILL, async (event, targetId) => {
    assertClientSender(event, deps);
    if (deps.captureBrowserStill) {
      return deps.captureBrowserStill(String(targetId));
    }
    return null;
  });

  return () => {
    for (const channel of Object.values(IPC_CHANNELS)) {
      ipcMain.removeHandler(channel);
    }
  };
}

import { z } from 'zod';

import {
  IPC_CHANNELS,
  type BrowserBoundsRect,
  type DesktopSettings,
  type DesktopSettingsPatch,
  type DesktopSettingsUpdateResponse,
  type ServerRecoveryState,
  type TitleBarColors,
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

const targetIdSchema = z.string().trim().min(1).max(128);
/** Chromium's smallest page zoom. */
const MIN_TAB_ZOOM = 0.25;
/** A tab's page zoom: scaled down to fit a device size, never up. */
const zoomFactorSchema = z.number().finite().min(MIN_TAB_ZOOM).max(1);

const browserBoundsRectSchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().nonnegative(),
    height: z.number().finite().nonnegative(),
  })
  .strict();

// A CSS color the page computed: rgb()/rgba()/hsl() or a hex value.
const cssColorSchema = z
  .string()
  .trim()
  .max(64)
  .regex(/^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla)\([0-9.,%\s/]+\))$/i);

const titleBarColorsSchema = z
  .object({ color: cssColorSchema, symbolColor: cssColorSchema })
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
  setBrowserZoom?: (targetId: string, factor: number) => Promise<void>;
  setTitleBarColors?: (colors: TitleBarColors) => void;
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

  ipcMain.handle(IPC_CHANNELS.BROWSER_SET_BOUNDS, async (event, rawTargetId, rawRect) => {
    assertClientSender(event, deps);
    const parsedTarget = targetIdSchema.safeParse(rawTargetId);
    if (!parsedTarget.success) {
      throw new Error('Invalid browser target id');
    }
    if (!deps.setBrowserBounds) return;
    if (rawRect === null || rawRect === undefined) {
      await deps.setBrowserBounds(parsedTarget.data, null);
      return;
    }
    const parsed = browserBoundsRectSchema.safeParse(rawRect);
    if (!parsed.success) {
      throw new Error('Invalid browser bounds rectangle');
    }
    await deps.setBrowserBounds(parsedTarget.data, parsed.data);
  });

  ipcMain.handle(IPC_CHANNELS.BROWSER_SET_ZOOM, async (event, rawTargetId, rawFactor) => {
    assertClientSender(event, deps);
    const parsedTarget = targetIdSchema.safeParse(rawTargetId);
    if (!parsedTarget.success) {
      throw new Error('Invalid browser target id');
    }
    const parsed = zoomFactorSchema.safeParse(rawFactor);
    if (!parsed.success) {
      throw new Error('Invalid browser zoom factor');
    }
    await deps.setBrowserZoom?.(parsedTarget.data, parsed.data);
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW_SET_TITLE_BAR_COLORS, (event, rawColors) => {
    assertClientSender(event, deps);
    const parsed = titleBarColorsSchema.safeParse(rawColors);
    if (!parsed.success) {
      throw new Error('Invalid title bar colors');
    }
    deps.setTitleBarColors?.(parsed.data);
  });

  ipcMain.handle(IPC_CHANNELS.BROWSER_CAPTURE_STILL, async (event, rawTargetId) => {
    assertClientSender(event, deps);
    const parsedTarget = targetIdSchema.safeParse(rawTargetId);
    if (!parsedTarget.success) {
      throw new Error('Invalid browser target id');
    }
    if (deps.captureBrowserStill) {
      return deps.captureBrowserStill(parsedTarget.data);
    }
    return null;
  });

  return () => {
    for (const channel of Object.values(IPC_CHANNELS)) {
      ipcMain.removeHandler(channel);
    }
  };
}

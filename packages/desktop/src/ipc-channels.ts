export const IPC_CHANNELS = {
  SETTINGS_GET: 'funny-desktop:settings:get',
  SETTINGS_UPDATE: 'funny-desktop:settings:update',
  SERVER_GET_RECOVERY: 'funny-desktop:server:get-recovery',
  SERVER_RESTART: 'funny-desktop:server:restart',
  BROWSER_SET_BOUNDS: 'funny-desktop:browser:set-bounds',
  BROWSER_CAPTURE_STILL: 'funny-desktop:browser:capture-still',
  WINDOW_SET_TITLE_BAR_COLORS: 'funny-desktop:window:set-title-bar-colors',
} as const;

export type ServerMode = 'local' | 'remote';

export interface DesktopSettings {
  serverMode: ServerMode;
  remoteServerUrl: string | null;
  localServerPort: number;
  startLocalRunner: boolean;
  embeddedBrowserEnabled: boolean;
}

export interface DesktopSettingsPatch {
  serverMode?: ServerMode;
  remoteServerUrl?: string | null;
  localServerPort?: number;
  startLocalRunner?: boolean;
  embeddedBrowserEnabled?: boolean;
}

export interface DesktopSettingsUpdateResult {
  ok: true;
  settings: DesktopSettings;
}

export interface DesktopSettingsUpdateError {
  ok: false;
  error: string;
}

export type DesktopSettingsUpdateResponse =
  | DesktopSettingsUpdateResult
  | DesktopSettingsUpdateError;

export interface BrowserBoundsRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ServerRecoveryKind = 'startup-failed' | 'crashed' | 'port-in-use';

export interface ServerRecoveryState {
  kind: ServerRecoveryKind;
  message: string;
  port?: number;
  exitCode?: number | null;
  signal?: string | null;
  logs: string[];
}

export interface FunnyDesktopApi {
  readonly instanceId: string;
  readonly settings: {
    get(): Promise<DesktopSettings>;
    update(patch: DesktopSettingsPatch): Promise<DesktopSettingsUpdateResponse>;
  };
  readonly server: {
    getRecoveryState(): Promise<ServerRecoveryState | null>;
    restart(): Promise<void>;
  };
  readonly browser: {
    setBounds(targetId: string, rect: BrowserBoundsRect | null): Promise<void>;
    captureStill(targetId: string): Promise<string | null>;
  };
  readonly titleBar: {
    /** Paint the window controls (−, □, ×) in the page's theme colors. */
    setColors(colors: TitleBarColors): Promise<void>;
  };
}

/** The colors of the window controls drawn over the page's top strip. */
export interface TitleBarColors {
  /** The strip's background, a CSS color. */
  color: string;
  /** The controls' symbols, a CSS color. */
  symbolColor: string;
}

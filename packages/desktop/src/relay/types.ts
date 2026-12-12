export const DEFAULT_BROWSER_CONTEXT_ID = 'DEFAULT0000000000000000000000000';
export const RELAY_DESCRIPTOR_FILENAME = 'desktop-relay.json';
export const MAX_RELAY_MESSAGE_BYTES = 32 * 1024 * 1024;

export type CdpJsonValue =
  | string
  | number
  | boolean
  | null
  | CdpJsonValue[]
  | { [key: string]: CdpJsonValue | undefined };

export type CdpPayload = { [key: string]: CdpJsonValue | undefined };

export interface DebuggerEventLike {
  readonly defaultPrevented?: boolean;
}

export interface ElectronCookieLike {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  expirationDate?: number;
  httpOnly?: boolean;
  secure?: boolean;
  session?: boolean;
  sameSite?: string;
}

export interface ElectronCookieSetDetails {
  url: string;
  name: string;
  value: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  expirationDate?: number;
  sameSite?: 'unspecified' | 'no_restriction' | 'lax' | 'strict';
}

export interface CdpCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  size: number;
  httpOnly: boolean;
  secure: boolean;
  session: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
  [key: string]: CdpJsonValue | undefined;
}

export interface CdpCookieParam {
  name: string;
  value: string;
  url?: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  expires?: number;
  sameSite?: string;
}

export interface TabSessionCookiesLike {
  get(filter: Record<string, never>): Promise<ElectronCookieLike[]>;
  set(details: ElectronCookieSetDetails): Promise<void>;
  remove(url: string, name: string): Promise<void>;
}

export interface TabSessionLike {
  cookies: TabSessionCookiesLike;
  clearStorageData?(): Promise<void>;
}

export interface DebuggerLike {
  isAttached(): boolean;
  attach(protocolVersion?: string): void;
  sendCommand(method: string, commandParams?: CdpPayload, sessionId?: string): Promise<CdpPayload>;
  on(
    event: 'message',
    listener: (
      event: DebuggerEventLike,
      method: string,
      params: CdpPayload,
      sessionId: string,
    ) => void,
  ): void;
}

export interface RelayTab {
  readonly targetId: string;
  readonly browserContextId: string | null;
  readonly cdp: DebuggerLike;
  readonly session: TabSessionLike;
  getTitle(): string;
  getUrl(): string;
  isDestroyed(): boolean;
  close(): void;
  focus?(): void;
}

export interface RelayTargetInfo {
  targetId: string;
  type: 'page';
  title: string;
  url: string;
  attached: boolean;
  canAccessOpener: boolean;
  browserContextId: string;
  [key: string]: CdpJsonValue | undefined;
}

export interface RelayBrowserVersion {
  protocolVersion: string;
  product: string;
  revision: string;
  userAgent: string;
  jsVersion: string;
  [key: string]: CdpJsonValue | undefined;
}

export interface RelayAdapter {
  getVersion(): RelayBrowserVersion;
  listTabs(): RelayTab[];
  getTab(targetId: string): RelayTab | undefined;
  createTab(url: string, browserContextId?: string): Promise<RelayTab>;
  closeTab(targetId: string): boolean;
  activateTab(targetId: string): void;
  createBrowserContext(): string;
  disposeBrowserContext(browserContextId: string): Promise<void>;
  listBrowserContextIds(): string[];
  getSessionForContext(browserContextId?: string): TabSessionLike | undefined;
  setDownloadBehavior?(behavior: string, downloadPath?: string): void;
  clearProfile?(browserContextId?: string): Promise<void>;
}

export interface RelayDescriptor {
  version: 1;
  instanceId: string;
  pid: number;
  endpoint: string;
  port: number;
  token: string;
  startedAt: string;
}

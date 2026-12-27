export const DEFAULT_BROWSER_CONTEXT_ID = 'DEFAULT0000000000000000000000000';

declare const profileKeyBrand: unique symbol;

/**
 * One funny user's browser profile on the desktop app: a key that passed the
 * relay's pattern (`asProfileKey`). The base adapter requires it everywhere,
 * so a call that forgets it does not compile (it can no longer fall into the
 * shared default profile).
 */
export type ProfileKey = string & { readonly [profileKeyBrand]: true };

/** A profile key a relay path may name: what the runner derives from a funny user id. */
const PROFILE_KEY_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** A raw key as a `ProfileKey`, or null when it does not match the pattern. */
export function asProfileKey(raw: string): ProfileKey | null {
  // SAFETY: the pattern check is exactly what makes a string a ProfileKey.
  return PROFILE_KEY_PATTERN.test(raw) ? (raw as ProfileKey) : null;
}

/**
 * The browser profile of a relay connection that names none: one funny user
 * per profile key, so a key other than this one never sees its tabs.
 */
// SAFETY: 'default' matches PROFILE_KEY_PATTERN.
export const DEFAULT_PROFILE_KEY = 'default' as ProfileKey;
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
  /** The profile (one funny user) the tab belongs to. */
  readonly profileKey: ProfileKey;
  /** The tab whose page opened this one (`window.open`, `target=_blank`), so the runner follows popups. */
  readonly openerId?: string | null;
  readonly cdp: DebuggerLike;
  readonly session: TabSessionLike;
  getTitle(): string;
  getUrl(): string;
  isDestroyed(): boolean;
  close(): void;
  /** Mute or unmute everything the tab plays, frames included. */
  setAudioMuted(muted: boolean): void;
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

/**
 * The desktop app's browser as the relay drives it: every profile's tabs and
 * contexts. Anything about one profile names it (`ProfileKey`, required).
 */
export interface RelayAdapter {
  getVersion(): RelayBrowserVersion;
  listTabs(): RelayTab[];
  getTab(targetId: string): RelayTab | undefined;
  /** A tab in `browserContextId`, or in the persistent profile of `profileKey` without one. */
  createTab(
    url: string,
    browserContextId: string | undefined,
    profileKey: ProfileKey,
  ): Promise<RelayTab>;
  closeTab(targetId: string): boolean;
  activateTab(targetId: string): void;
  /** A new ephemeral context, owned by `profileKey`. */
  createBrowserContext(profileKey: ProfileKey): string;
  disposeBrowserContext(browserContextId: string): Promise<void>;
  /** The ephemeral contexts of `profileKey`. */
  listBrowserContextIds(profileKey: ProfileKey): string[];
  /** The context's session, or the persistent session of `profileKey` without one. */
  getSessionForContext(
    browserContextId: string | undefined,
    profileKey: ProfileKey,
  ): TabSessionLike | undefined;
  /** The download behavior of `profileKey`'s sessions, never another profile's. */
  setDownloadBehavior?(
    behavior: string,
    downloadPath: string | undefined,
    profileKey: ProfileKey,
  ): void;
  /** Cancel a running download of `profileKey`; false when that profile has none by this guid. */
  cancelDownload?(guid: string, profileKey: ProfileKey): boolean;
  /** Clear the persistent profile of `profileKey`. */
  clearProfile?(profileKey: ProfileKey): Promise<void>;
}

/** The relay's browser as one connection (one profile) sees it: `scopeAdapterToProfile`. */
export interface ProfileAdapter {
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
  cancelDownload?(guid: string): boolean;
  clearProfile?(): Promise<void>;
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

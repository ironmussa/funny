export type Unsubscribe = () => void;

export interface ClientDiagnostic {
  capability: keyof ClientPlatform | 'platform';
  operation: string;
  error: unknown;
  optional?: boolean;
}

export interface DiagnosticService {
  report(diagnostic: ClientDiagnostic): void;
}

export interface StorageChange {
  key: string;
  value: string | null;
}

export interface StorageService {
  read(key: string): string | null;
  write(key: string, value: string): void;
  remove(key: string): void;
  subscribe(listener: (change: StorageChange) => void): Unsubscribe;
}

export interface ClientLocation {
  pathname: string;
  search: string;
  hash: string;
}

export interface NavigationOptions {
  replace?: boolean;
}

export interface NavigationService {
  current(): ClientLocation;
  navigate(to: ClientLocation, options?: NavigationOptions): void;
  subscribe(listener: (location: ClientLocation) => void): Unsubscribe;
}

export type HostMode = 'browser' | 'native';

export interface TransportEnvironment {
  hostMode: HostMode;
  pageOrigin: string;
  localServerPort: number;
  nativeServerOrigin?: string;
  remoteOriginAllowlist: readonly string[];
}

export interface ClientHttpRequest {
  url: string;
  method?: string;
  headers?: Readonly<Record<string, string>>;
  body?: string;
  cancellation?: ClientCancellation;
}

export interface ClientCancellation {
  readonly aborted: boolean;
  subscribe(listener: () => void): Unsubscribe;
}

export interface ClientHttpResponse {
  status: number;
  ok: boolean;
  headers: Readonly<Record<string, string>>;
  text(): Promise<string>;
}

export interface TransportService {
  readonly environment: TransportEnvironment;
  request(request: ClientHttpRequest): Promise<ClientHttpResponse>;
}

export interface LifecycleSnapshot {
  focused: boolean;
  visible: boolean;
}

export interface LifecycleService {
  current(): LifecycleSnapshot;
  subscribe(listener: (snapshot: LifecycleSnapshot) => void): Unsubscribe;
}

export type SemanticEffect =
  | {
      type: 'toast';
      level: 'info' | 'success' | 'warning' | 'error';
      message: string;
      description?: string;
    }
  | { type: 'notification'; title: string; body?: string; tag?: string }
  | { type: 'application-event'; name: string; detail?: unknown };

export interface EffectService {
  emit(effect: SemanticEffect): void;
}

export interface DesktopBrowserBoundsRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DesktopSettingsSnapshot {
  serverMode: 'local' | 'remote';
  remoteServerUrl: string | null;
  localServerPort: number;
  startLocalRunner: boolean;
  embeddedBrowserEnabled: boolean;
}

export interface DesktopSettingsUpdate {
  serverMode?: 'local' | 'remote';
  remoteServerUrl?: string | null;
  localServerPort?: number;
  startLocalRunner?: boolean;
  embeddedBrowserEnabled?: boolean;
}

export type DesktopSettingsUpdateResult =
  | { ok: true; settings: DesktopSettingsSnapshot }
  | { ok: false; error: string };

export interface DesktopCapability {
  readonly instanceId: string;
  readonly settings: {
    get(): Promise<DesktopSettingsSnapshot>;
    update(patch: DesktopSettingsUpdate): Promise<DesktopSettingsUpdateResult>;
  };
  readonly browser: {
    setBounds(targetId: string, rect: DesktopBrowserBoundsRect | null): Promise<void>;
    captureStill(targetId: string): Promise<string | null>;
    /**
     * Zoom a tab's page (1 = 100%): a device size larger than the panel shows
     * scaled down. Absent in an older desktop build.
     */
    setZoom?(targetId: string, factor: number): Promise<void>;
    /**
     * Called with a tab's target id when the user clicks, types or scrolls in
     * the native view (not the agent); returns the unsubscribe. Absent in an
     * older desktop build.
     */
    onUserInput?(listener: (targetId: string) => void): () => void;
  };
  /** Absent in a desktop build that still has the system title bar. */
  readonly titleBar?: {
    /** Paint the controls (minimize, maximize, close) drawn over the page's top strip. */
    setColors(colors: { color: string; symbolColor: string }): Promise<void>;
  };
}

export interface ClientPlatform {
  storage: StorageService;
  navigation: NavigationService;
  transport: TransportService;
  lifecycle: LifecycleService;
  effects: EffectService;
  diagnostics: DiagnosticService;
  desktop?: DesktopCapability;
}

const REQUIRED_METHODS = {
  storage: ['read', 'write', 'remove', 'subscribe'],
  navigation: ['current', 'navigate', 'subscribe'],
  transport: ['request'],
  lifecycle: ['current', 'subscribe'],
  effects: ['emit'],
  diagnostics: ['report'],
} as const satisfies Record<Exclude<keyof ClientPlatform, 'desktop'>, readonly string[]>;

export class InvalidClientPlatformError extends Error {
  readonly missing: readonly string[];

  constructor(missing: readonly string[]) {
    super(`Invalid client platform; missing capabilities: ${missing.join(', ')}`);
    this.name = 'InvalidClientPlatformError';
    this.missing = missing;
  }
}

type Capability = keyof typeof REQUIRED_METHODS;

function isCapability(key: string): key is Capability {
  return key in REQUIRED_METHODS;
}

/** The capabilities, in `REQUIRED_METHODS` order. */
const CAPABILITIES: readonly Capability[] = Object.keys(REQUIRED_METHODS).filter(isCapability);

/**
 * The properties `validateClientPlatform` reads from a candidate platform and
 * its services, before they are checked. Reading `service[method]` below fails
 * to type-check if a required method is missing here.
 */
interface UncheckedProperties {
  readonly storage?: unknown;
  readonly navigation?: unknown;
  readonly transport?: unknown;
  readonly lifecycle?: unknown;
  readonly effects?: unknown;
  readonly diagnostics?: unknown;
  readonly read?: unknown;
  readonly write?: unknown;
  readonly remove?: unknown;
  readonly subscribe?: unknown;
  readonly current?: unknown;
  readonly navigate?: unknown;
  readonly request?: unknown;
  readonly emit?: unknown;
  readonly report?: unknown;
  readonly environment?: unknown;
}

/** Whether `value` can carry properties (an object or a function). */
function hasProperties(value: unknown): value is UncheckedProperties {
  return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

export function validateClientPlatform(candidate: unknown): asserts candidate is ClientPlatform {
  const value = hasProperties(candidate) ? candidate : null;
  const missing: string[] = [];

  for (const capability of CAPABILITIES) {
    const service = value?.[capability];
    if (!hasProperties(service) || typeof service !== 'object') {
      missing.push(capability);
      continue;
    }
    for (const method of REQUIRED_METHODS[capability]) {
      if (typeof service[method] !== 'function') missing.push(`${capability}.${method}`);
    }
  }

  const transport = value?.transport;
  const environment = hasProperties(transport) ? transport.environment : undefined;
  if (transport && (!environment || typeof environment !== 'object')) {
    missing.push('transport.environment');
  }

  if (missing.length > 0) throw new InvalidClientPlatformError(missing);
}

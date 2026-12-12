import { errAsync, okAsync, ResultAsync } from 'neverthrow';

/**
 * Why installed fonts could not be listed: the platform has no way to list
 * them (Firefox, Safari), or the user refused the browser's permission.
 */
export type InstalledFontsError = 'unsupported' | 'denied';

/** The platform entry points the listing uses, injectable for tests. */
export interface InstalledFontsHost {
  /** The desktop app's `list_font_families` command. */
  listSystemFonts?: () => Promise<string[]>;
  /** Chromium's Local Font Access API. */
  queryLocalFonts?: () => Promise<ReadonlyArray<{ family: string }>>;
  /** `navigator.permissions.query` for the `local-fonts` permission. */
  permissionState?: () => Promise<PermissionState>;
  /** True in the Electron desktop app, where the main process auto-grants `local-fonts` for the client origin. */
  autoGrantsLocalFonts?: boolean;
}

/** Distinct family names, sorted, without macOS's dot-prefixed interface faces. */
export function normalizeFamilies(families: Iterable<string>): string[] {
  const byKey = new Map<string, string>();
  for (const raw of families) {
    const family = raw.trim();
    if (family.length === 0 || family.startsWith('.')) continue;
    const key = family.toLowerCase();
    if (!byKey.has(key)) byKey.set(key, family);
  }
  return [...byKey.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

export function createInstalledFonts(host: InstalledFontsHost) {
  let cached: string[] | null = null;

  /**
   * List the installed font families. In a browser this may show the
   * permission prompt, so call it from a user gesture.
   */
  function list(): ResultAsync<string[], InstalledFontsError> {
    if (cached) return okAsync(cached);
    const listSystemFonts = host.listSystemFonts;
    if (listSystemFonts) {
      return ResultAsync.fromPromise(listSystemFonts(), () => 'unsupported' as const).map(remember);
    }
    const query = host.queryLocalFonts;
    if (!query) return errAsync('unsupported');
    return ResultAsync.fromPromise(query(), () => 'denied' as const).andThen((fonts) => {
      const families = normalizeFamilies(fonts.map((font) => font.family));
      // A refused permission may answer an empty list instead of throwing.
      return families.length > 0 ? okAsync(remember(families)) : errAsync('denied' as const);
    });
  }

  function remember(families: string[]): string[] {
    cached = normalizeFamilies(families);
    return cached;
  }

  /**
   * Whether the list can be read without asking: always in the desktop app,
   * and in a browser where the permission was granted before.
   */
  async function canListSilently(): Promise<boolean> {
    if (host.listSystemFonts) return true;
    if (!host.queryLocalFonts) return false;
    if (host.autoGrantsLocalFonts) return true;
    if (!host.permissionState) return false;
    try {
      return (await host.permissionState()) === 'granted';
    } catch {
      return false;
    }
  }

  /** Whether this platform can list fonts at all. */
  function isSupported(): boolean {
    return Boolean(host.listSystemFonts || host.queryLocalFonts);
  }

  return { list, canListSilently, isSupported };
}

function browserHost(): InstalledFontsHost {
  if (typeof window === 'undefined') return {};
  if ('__TAURI_INTERNALS__' in window) {
    return {
      // `list_font_families` (src-tauri/src/fonts.rs) answers a `Vec<String>`.
      listSystemFonts: async () => {
        const { invoke } = await import('@tauri-apps/api/core');
        return invoke<string[]>('list_font_families');
      },
    };
  }
  // SAFETY: `queryLocalFonts` is not in TypeScript's DOM library yet; this view only
  // declares the optional function the Local Font Access API adds to `window`.
  const local = (window as { queryLocalFonts?: () => Promise<ReadonlyArray<{ family: string }>> })
    .queryLocalFonts;
  return {
    queryLocalFonts: local ? () => local.call(window) : undefined,
    autoGrantsLocalFonts: 'funnyDesktop' in window,
    permissionState: navigator.permissions
      ? async () =>
          // SAFETY: 'local-fonts' is a valid permission name in Chromium that the DOM
          // library's PermissionName union does not list yet.
          (await navigator.permissions.query({ name: 'local-fonts' as PermissionName })).state
      : undefined,
  };
}

export const installedFonts = createInstalledFonts(browserHost());

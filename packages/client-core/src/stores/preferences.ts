import type { DiagnosticService, StorageService, Unsubscribe } from '../platform';
import type { PortableStore } from './thread-read';
import { createStore } from './vanilla-store';

export const FONT_SIZES = ['small', 'default', 'large', 'extra-large'] as const;
export type FontSizePreference = (typeof FONT_SIZES)[number];

function parseFontSize(raw: string | null | undefined): FontSizePreference | undefined {
  return FONT_SIZES.find((size) => size === raw);
}
/**
 * A font choice for one slot (interface, reading, code, terminal), stored as a
 * string so the values saved before installed fonts existed stay valid:
 * - `theme`: the active theme's font;
 * - `system`: the platform's default UI or monospace font;
 * - `inherit`: the parent slot's font (reading follows interface, terminal
 *   follows code; never stored for interface or code);
 * - `family:<name>`: a font installed on this computer, by family name;
 * - anything else matching {@link CATALOG_ID}: a bundled catalog font. The
 *   catalog lives in the renderer, which falls back to the slot default for an
 *   id it does not know.
 */
export type FontChoice = string;

export const FONT_FAMILY_PREFIX = 'family:';
const CATALOG_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_FAMILY_LENGTH = 100;
/** Quotes, separators and characters that end a CSS declaration or rule. */
const UNSAFE_FAMILY_CHARACTERS = /["'`,;{}\\<>]/g;

function isControlCharacter(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return code < 0x20 || code === 0x7f;
}

/**
 * A family name as it may appear quoted in a CSS `font-family` value: no
 * quotes, separators or characters that end a declaration, collapsed spaces,
 * at most 100 characters. Returns `null` when nothing usable is left.
 */
export function sanitizeFontFamilyName(name: string): string | null {
  const clean = Array.from(name, (char) => (isControlCharacter(char) ? '' : char))
    .join('')
    .replace(UNSAFE_FAMILY_CHARACTERS, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_FAMILY_LENGTH)
    .trim();
  return clean.length > 0 ? clean : null;
}

/** The stored choice for an installed family, or `null` for an unusable name. */
export function installedFontChoice(name: string): FontChoice | null {
  const family = sanitizeFontFamilyName(name);
  return family === null ? null : `${FONT_FAMILY_PREFIX}${family}`;
}

/** The family name of an installed-font choice, or `null` for any other choice. */
export function installedFontFamily(choice: FontChoice): string | null {
  if (!choice.startsWith(FONT_FAMILY_PREFIX)) return null;
  return sanitizeFontFamilyName(choice.slice(FONT_FAMILY_PREFIX.length));
}

/**
 * Parse a stored font choice. `inherit` is only valid for slots that have a
 * parent; anything unusable gives `fallback`.
 */
export function parseFontChoice(
  raw: string | null,
  options: { fallback: FontChoice; allowInherit: boolean },
): FontChoice {
  if (raw === null) return options.fallback;
  if (raw === 'theme' || raw === 'system') return raw;
  if (raw === 'inherit') return options.allowInherit ? raw : options.fallback;
  if (raw.startsWith(FONT_FAMILY_PREFIX)) {
    const family = installedFontFamily(raw);
    return family === null ? options.fallback : `${FONT_FAMILY_PREFIX}${family}`;
  }
  return CATALOG_ID.test(raw) ? raw : options.fallback;
}

/** Interface (sans) font. Default: the theme's. */
const UI_FONT = { fallback: 'theme', allowInherit: false } as const;
/** Code font (editors, diffs, code blocks; terminals unless set). Default: the theme's. */
const CODE_FONT = { fallback: 'theme', allowInherit: false } as const;
/** Reading font (chat messages, rendered markdown). Default: the interface font. */
const READING_FONT = { fallback: 'inherit', allowInherit: true } as const;
/** Terminal font. Default: the code font. */
const TERMINAL_FONT = { fallback: 'inherit', allowInherit: true } as const;

/** How many of its threads a project may show in the sidebar before "N more". */
export const PROJECT_THREADS_LIMITS = [5, 8, 10, 15, 20] as const;
export type ProjectThreadsLimit = (typeof PROJECT_THREADS_LIMITS)[number];
export const DEFAULT_PROJECT_THREADS_LIMIT: ProjectThreadsLimit = 8;

/** Parse a stored limit; anything that is not one of the choices gives the default. */
export function parseProjectThreadsLimit(raw: string | null): ProjectThreadsLimit {
  return (
    PROJECT_THREADS_LIMITS.find((limit) => String(limit) === raw) ?? DEFAULT_PROJECT_THREADS_LIMIT
  );
}

export const PREFERENCE_KEYS = {
  fontSize: 'funny_font_size',
  uiFont: 'funny_ui_font',
  monoFont: 'funny_mono_font',
  readingFont: 'funny_reading_font',
  terminalFont: 'funny_terminal_font',
  codeLigatures: 'funny_code_ligatures',
  projectThreadsLimit: 'funny_project_threads_limit',
  notificationsEnabled: 'funny_notifications_enabled',
  notificationSoundEnabled: 'funny_notifications_sound',
  hiddenPromptModels: 'funny_hidden_prompt_models',
  hiddenPromptModelsVersion: 'funny_hidden_prompt_models_version',
} as const;

export interface ClientPreferencesState {
  fontSize: FontSizePreference;
  /** Interface font. */
  uiFont: FontChoice;
  /** Code font (the key keeps its old name: stored as `funny_mono_font`). */
  monoFont: FontChoice;
  readingFont: FontChoice;
  terminalFont: FontChoice;
  /** Programming ligatures in editors, diffs and code blocks (never terminals). */
  codeLigatures: boolean;
  /** How many threads each project shows in the sidebar before "N more". */
  projectThreadsLimit: ProjectThreadsLimit;
  notificationsEnabled: boolean;
  notificationSoundEnabled: boolean;
  hiddenPromptModels: string[];
  setFontSize(value: FontSizePreference): void;
  setUiFont(value: FontChoice): void;
  setMonoFont(value: FontChoice): void;
  setReadingFont(value: FontChoice): void;
  setTerminalFont(value: FontChoice): void;
  setCodeLigatures(value: boolean): void;
  setProjectThreadsLimit(value: ProjectThreadsLimit): void;
  setNotificationsEnabled(value: boolean): void;
  setNotificationSoundEnabled(value: boolean): void;
  setHiddenPromptModels(value: string[]): void;
}

function safeRead(
  storage: StorageService,
  diagnostics: DiagnosticService,
  key: string,
): string | null {
  try {
    return storage.read(key);
  } catch (error) {
    diagnostics.report({ capability: 'storage', operation: `read:${key}`, error });
    return null;
  }
}

/** The font preferences a storage key holds. */
type FontPreferences = Pick<
  ClientPreferencesState,
  'uiFont' | 'monoFont' | 'readingFont' | 'terminalFont' | 'codeLigatures'
>;

/**
 * The state change a stored font preference makes when another tab writes
 * it, or `null` when the key is not a font preference.
 */
function fontPreferencePatch(key: string, value: string | null): Partial<FontPreferences> | null {
  switch (key) {
    case PREFERENCE_KEYS.uiFont:
      return { uiFont: parseFontChoice(value, UI_FONT) };
    case PREFERENCE_KEYS.monoFont:
      return { monoFont: parseFontChoice(value, CODE_FONT) };
    case PREFERENCE_KEYS.readingFont:
      return { readingFont: parseFontChoice(value, READING_FONT) };
    case PREFERENCE_KEYS.terminalFont:
      return { terminalFont: parseFontChoice(value, TERMINAL_FONT) };
    case PREFERENCE_KEYS.codeLigatures:
      return { codeLigatures: value === '1' };
    default:
      return null;
  }
}

export function createClientPreferencesStore(options: {
  storage: StorageService;
  diagnostics: DiagnosticService;
  defaultHiddenPromptModels: () => string[];
  hiddenPromptModelsVersion?: string;
}): PortableStore<ClientPreferencesState> {
  const { storage, diagnostics } = options;
  const version = options.hiddenPromptModelsVersion ?? '1';
  const fontSizeRaw = safeRead(storage, diagnostics, PREFERENCE_KEYS.fontSize);
  const storedVersion = safeRead(storage, diagnostics, PREFERENCE_KEYS.hiddenPromptModelsVersion);
  let hiddenPromptModels = options.defaultHiddenPromptModels();
  if (storedVersion === version) {
    try {
      const parsed: unknown = JSON.parse(
        safeRead(storage, diagnostics, PREFERENCE_KEYS.hiddenPromptModels) ?? '[]',
      );
      if (!Array.isArray(parsed)) throw new Error('Hidden model preferences must be an array');
      hiddenPromptModels = parsed.filter((value): value is string => typeof value === 'string');
    } catch (error) {
      diagnostics.report({ capability: 'storage', operation: 'decode:hiddenPromptModels', error });
    }
  } else {
    storage.write(PREFERENCE_KEYS.hiddenPromptModels, JSON.stringify(hiddenPromptModels));
    storage.write(PREFERENCE_KEYS.hiddenPromptModelsVersion, version);
  }

  const store = createStore<ClientPreferencesState>((set) => ({
    fontSize: parseFontSize(fontSizeRaw) ?? 'default',
    uiFont: parseFontChoice(safeRead(storage, diagnostics, PREFERENCE_KEYS.uiFont), UI_FONT),
    monoFont: parseFontChoice(safeRead(storage, diagnostics, PREFERENCE_KEYS.monoFont), CODE_FONT),
    readingFont: parseFontChoice(
      safeRead(storage, diagnostics, PREFERENCE_KEYS.readingFont),
      READING_FONT,
    ),
    terminalFont: parseFontChoice(
      safeRead(storage, diagnostics, PREFERENCE_KEYS.terminalFont),
      TERMINAL_FONT,
    ),
    codeLigatures: safeRead(storage, diagnostics, PREFERENCE_KEYS.codeLigatures) === '1',
    projectThreadsLimit: parseProjectThreadsLimit(
      safeRead(storage, diagnostics, PREFERENCE_KEYS.projectThreadsLimit),
    ),
    notificationsEnabled:
      safeRead(storage, diagnostics, PREFERENCE_KEYS.notificationsEnabled) === '1',
    notificationSoundEnabled:
      safeRead(storage, diagnostics, PREFERENCE_KEYS.notificationSoundEnabled) === '1',
    hiddenPromptModels,
    setFontSize(value) {
      set({ fontSize: value });
      storage.write(PREFERENCE_KEYS.fontSize, value);
    },
    setUiFont(value) {
      const uiFont = parseFontChoice(value, UI_FONT);
      set({ uiFont });
      storage.write(PREFERENCE_KEYS.uiFont, uiFont);
    },
    setMonoFont(value) {
      const monoFont = parseFontChoice(value, CODE_FONT);
      set({ monoFont });
      storage.write(PREFERENCE_KEYS.monoFont, monoFont);
    },
    setReadingFont(value) {
      const readingFont = parseFontChoice(value, READING_FONT);
      set({ readingFont });
      storage.write(PREFERENCE_KEYS.readingFont, readingFont);
    },
    setTerminalFont(value) {
      const terminalFont = parseFontChoice(value, TERMINAL_FONT);
      set({ terminalFont });
      storage.write(PREFERENCE_KEYS.terminalFont, terminalFont);
    },
    setCodeLigatures(value) {
      set({ codeLigatures: value });
      storage.write(PREFERENCE_KEYS.codeLigatures, value ? '1' : '0');
    },
    setProjectThreadsLimit(value) {
      set({ projectThreadsLimit: value });
      storage.write(PREFERENCE_KEYS.projectThreadsLimit, String(value));
    },
    setNotificationsEnabled(value) {
      set({ notificationsEnabled: value });
      storage.write(PREFERENCE_KEYS.notificationsEnabled, value ? '1' : '0');
    },
    setNotificationSoundEnabled(value) {
      set({ notificationSoundEnabled: value });
      storage.write(PREFERENCE_KEYS.notificationSoundEnabled, value ? '1' : '0');
    },
    setHiddenPromptModels(value) {
      set({ hiddenPromptModels: value });
      storage.write(PREFERENCE_KEYS.hiddenPromptModels, JSON.stringify(value));
    },
  }));

  const unsubscribe: Unsubscribe = storage.subscribe((change) => {
    if (change.key === PREFERENCE_KEYS.fontSize) {
      const fontSize = parseFontSize(change.value);
      if (fontSize) store.setState({ fontSize });
    }
    const fontPatch = fontPreferencePatch(change.key, change.value);
    if (fontPatch) store.setState(fontPatch);
    if (change.key === PREFERENCE_KEYS.projectThreadsLimit) {
      store.setState({ projectThreadsLimit: parseProjectThreadsLimit(change.value) });
    }
    if (change.key === PREFERENCE_KEYS.notificationsEnabled) {
      store.setState({ notificationsEnabled: change.value === '1' });
    }
    if (change.key === PREFERENCE_KEYS.notificationSoundEnabled) {
      store.setState({ notificationSoundEnabled: change.value === '1' });
    }
    if (change.key === PREFERENCE_KEYS.hiddenPromptModels && change.value) {
      try {
        const parsed: unknown = JSON.parse(change.value);
        if (Array.isArray(parsed)) {
          store.setState({
            hiddenPromptModels: parsed.filter(
              (value): value is string => typeof value === 'string',
            ),
          });
        }
      } catch (error) {
        diagnostics.report({
          capability: 'storage',
          operation: 'decode:hiddenPromptModels',
          error,
        });
      }
    }
  });
  return Object.assign(store, { dispose: unsubscribe });
}

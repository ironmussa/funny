import {
  createClientPreferencesStore,
  type ClientPreferencesState,
  type FontChoice,
  type FontSizePreference,
} from '@funny/client-core/stores/preferences';
import type { ToolPermission, UpdateProfileRequest } from '@funny/shared';
import type { ProfileResponse } from '@funny/shared/contracts/profile';
import { MODEL_REGISTRY } from '@funny/shared/models';
import { create } from 'zustand';

import { updateProfile } from '@/data/profile/actions';
import { systemApi } from '@/lib/api/system';
import {
  catalogFontsToLoad,
  fontCssValues,
  primaryFamilies,
  type SlotFonts,
} from '@/lib/font-families';
import { clientComposition } from '@/platform/client-composition';
import { applyWebFontFamilies, loadWebFonts } from '@/platform/web/font-family-effects';
import { applyWebFontSize } from '@/platform/web/font-size-effects';

export type { ToolPermission };
export type Editor = 'cursor' | 'vscode' | 'windsurf' | 'zed' | 'sublime' | 'vim';
/** Shell ID — now dynamic, detected from the system. */
export type TerminalShell = string;

interface DetectedShell {
  id: string;
  label: string;
  path: string;
}

const editorLabels: Record<Editor, string> = {
  cursor: 'Cursor',
  vscode: 'VS Code',
  windsurf: 'Windsurf',
  zed: 'Zed',
  sublime: 'Sublime Text',
  vim: 'Vim',
};

export const ALL_STANDARD_TOOLS = [
  'Read',
  'Edit',
  'Write',
  'Bash',
  'Glob',
  'Grep',
  'WebSearch',
  'WebFetch',
  'Task',
  'TodoWrite',
  'NotebookEdit',
] as const;

/** i18n keys of tool labels, keyed by tool name. */
export const TOOL_LABELS = {
  Read: 'tools.readFile',
  Edit: 'tools.editFile',
  Write: 'tools.writeFile',
  Bash: 'tools.runCommand',
  Glob: 'tools.findFiles',
  Grep: 'tools.searchCode',
  WebSearch: 'tools.webSearch',
  WebFetch: 'tools.fetchUrl',
  Task: 'tools.subagent',
  TodoWrite: 'tools.todos',
  NotebookEdit: 'tools.editNotebook',
} satisfies Record<(typeof ALL_STANDARD_TOOLS)[number], string>;

const DEFAULT_TOOL_PERMISSIONS: Record<string, ToolPermission> = Object.fromEntries(
  ALL_STANDARD_TOOLS.map((tool): [string, ToolPermission] => [tool, 'allow']),
);

export type FontSize = FontSizePreference;
export type { FontChoice };

const FONT_SIZE_VALUES: Record<FontSize, string> = {
  small: '13px',
  default: '14px',
  large: '16px',
};

/**
 * Monospace code font size (px) — denser scale for inline code blocks in chat
 * (`WaitingCards`, prose code) and the `--code-font-size` var. NOT used by the
 * diff anymore — the diff aligns with the editor via `DIFF_FONT_SIZE_PX`.
 */
export const CODE_FONT_SIZE_PX: Record<FontSize, number> = {
  small: 11,
  default: 11,
  large: 13,
};

/** Monospace code row/line height (px) — for the dense CODE scale (chat code). */
export const CODE_LINE_HEIGHT_PX: Record<FontSize, number> = {
  small: 20,
  default: 20,
  large: 24,
};

/** Monaco editor font size (px) — also exposed as `--editor-font-size`. */
export const EDITOR_FONT_SIZE_PX: Record<FontSize, number> = {
  small: 11,
  default: 12,
  large: 13,
};

/** Terminal font size (px) — used for xterm terminals and exposed as `--terminal-font-size`. */
export const TERMINAL_FONT_SIZE_PX: Record<FontSize, number> = {
  small: 12,
  default: 13,
  large: 15,
};

/**
 * The chips (branch, label, PR, git stats, powerline chips, everywhere: sidebars,
 * kanban, factory): text, icon and height in px. They grow much less than the
 * root size, so a Large setting keeps them compact, and every chip shares them.
 * 15px is the History graph's ref chip height (`BRANCH_CHIP_HEIGHT_PX`).
 */
export const CHIP_SIZE_PX: Record<FontSize, { font: number; icon: number; height: number }> = {
  small: { font: 10, icon: 10, height: 15 },
  default: { font: 11, icon: 11, height: 15 },
  large: { font: 11, icon: 11, height: 15 },
};

/** Prose font size (px) — used for chat messages. */
export const PROSE_FONT_SIZE_PX: Record<FontSize, number> = {
  small: 13,
  default: 14,
  large: 16,
};

/** Prose line height (px) — leading-relaxed ratio ≈ 1.625×. */
export const PROSE_LINE_HEIGHT_PX: Record<FontSize, number> = {
  small: 21.1,
  default: 22.75,
  large: 26,
};

/**
 * Diff font size (px) — independent scale exposed as `--diff-font-size` so
 * diffs, Monaco editors (`EDITOR_FONT_SIZE_PX`), and terminals
 * (`TERMINAL_FONT_SIZE_PX`) can each be tuned separately.
 */
export const DIFF_FONT_SIZE_PX: Record<FontSize, number> = {
  small: 11,
  default: 12,
  large: 13,
};

/**
 * Diff row/line height (px) — Monaco-style leading. Monaco derives its line
 * height as `round(GOLDEN_LINE_HEIGHT_RATIO × fontSize)`, where the ratio is 1.5
 * on Linux (the funny runner platform). These values mirror that for the diff
 * font sizes (11→17, 12→18, 13→20) so diff rows stay balanced and legible.
 */
export const DIFF_ROW_HEIGHT_PX: Record<FontSize, number> = {
  small: 17,
  default: 18,
  large: 20,
};

/**
 * Default models shown in the dropdown on first run. Only essential models
 * are visible — users can enable more from Settings > Models.
 */
const DEFAULT_VISIBLE_MODELS = new Set([
  // Core Claude models (most common)
  'claude:haiku',
  'claude:sonnet',
  'claude:opus-4.8',
  // Dynamic provider defaults
  'pi:default',
  'cursor:default',
]);

/**
 * Compute all model keys from the registry as `provider:model` strings.
 */
function getAllModelKeys(): string[] {
  const keys: string[] = [];
  for (const [provider, models] of Object.entries(MODEL_REGISTRY)) {
    for (const modelKey of Object.keys(models)) {
      keys.push(`${provider}:${modelKey}`);
    }
  }
  return keys;
}

const portablePreferences = createClientPreferencesStore({
  storage: clientComposition.platform.storage,
  diagnostics: clientComposition.platform.diagnostics,
  defaultHiddenPromptModels: () =>
    getAllModelKeys().filter((key) => !DEFAULT_VISIBLE_MODELS.has(key)),
});
const initialPreferences = portablePreferences.getState();

function applyFontSize(size: FontSize) {
  // SAFETY: FONT_SIZE_VALUES is a Record<FontSize, string>, so its keys are exactly the
  // FontSize values, and the entries built from them give every FontSize one value.
  applyWebFontSize(
    size,
    Object.fromEntries(
      (Object.keys(FONT_SIZE_VALUES) as FontSize[]).map((value) => [
        value,
        {
          root: FONT_SIZE_VALUES[value],
          editor: EDITOR_FONT_SIZE_PX[value],
          diff: DIFF_FONT_SIZE_PX[value],
          diffRow: DIFF_ROW_HEIGHT_PX[value],
          terminal: TERMINAL_FONT_SIZE_PX[value],
          code: CODE_FONT_SIZE_PX[value],
          chip: CHIP_SIZE_PX[value],
        },
      ]),
    ) as Record<FontSize, import('@/platform/web/font-size-effects').FontSizeCssValues>,
  );
}

function slotFonts(preferences: ClientPreferencesState): SlotFonts {
  return {
    ui: preferences.uiFont,
    reading: preferences.readingFont,
    code: preferences.monoFont,
    terminal: preferences.terminalFont,
  };
}

let fontApplication = 0;

/**
 * Load the fonts the choices use, then point the CSS variables at them. Only
 * the latest call applies, so quick changes cannot land out of order. At
 * startup the variables are set at once too: the page should not first render
 * in the theme's fonts while the chosen ones download.
 */
function applyFontFamilies(preferences: ClientPreferencesState, immediate = false) {
  const fonts = slotFonts(preferences);
  const ligatures = preferences.codeLigatures;
  const application = ++fontApplication;
  if (immediate) applyWebFontFamilies(fontCssValues(fonts), ligatures);
  const loaders = catalogFontsToLoad(fonts).flatMap((font) => (font.load ? [font.load] : []));
  void loadWebFonts(loaders, primaryFamilies(fonts)).then(() => {
    if (application === fontApplication) applyWebFontFamilies(fontCssValues(fonts), ligatures);
  });
}

function fontsChanged(next: ClientPreferencesState, previous: ClientPreferencesState): boolean {
  return (
    next.uiFont !== previous.uiFont ||
    next.monoFont !== previous.monoFont ||
    next.readingFont !== previous.readingFont ||
    next.terminalFont !== previous.terminalFont ||
    next.codeLigatures !== previous.codeLigatures
  );
}

interface SettingsState {
  defaultEditor: Editor;
  useInternalEditor: boolean;
  terminalShell: TerminalShell;
  availableShells: DetectedShell[];
  shellsLoaded: boolean;
  toolPermissions: Record<string, ToolPermission>;
  fontSize: FontSize;
  /** Interface font; `theme` keeps the active theme's font. */
  uiFont: FontChoice;
  /** Code font: editors, diffs, code blocks, and terminals while `terminalFont` is `inherit`. */
  monoFont: FontChoice;
  /** Chat messages and rendered markdown; `inherit` follows `uiFont`. */
  readingFont: FontChoice;
  /** Terminal panes; `inherit` follows `monoFont`. */
  terminalFont: FontChoice;
  /** Programming ligatures in editors, diffs and code blocks (never terminals). */
  codeLigatures: boolean;
  notificationsEnabled: boolean;
  notificationSoundEnabled: boolean;
  /** `provider:model` keys hidden from the prompt input model picker. */
  hiddenPromptModels: string[];
  /** Experimental thread viewer engine (client-only, localStorage-backed). */
  _initialized: boolean;
  initializeFromProfile: (profile: ProfileResponse) => void;
  setDefaultEditor: (editor: Editor) => void;
  setUseInternalEditor: (use: boolean) => void;
  setTerminalShell: (shell: TerminalShell) => void;
  setFontSize: (size: FontSize) => void;
  setUiFont: (font: FontChoice) => void;
  setMonoFont: (font: FontChoice) => void;
  setReadingFont: (font: FontChoice) => void;
  setTerminalFont: (font: FontChoice) => void;
  setCodeLigatures: (enabled: boolean) => void;
  setNotificationsEnabled: (enabled: boolean) => void;
  setNotificationSoundEnabled: (enabled: boolean) => void;
  setPromptModelVisible: (combinedKey: string, visible: boolean) => void;
  resetPromptModelVisibility: () => void;
  fetchAvailableShells: () => Promise<void>;
  setToolPermission: (toolName: string, permission: ToolPermission) => void;
  resetToolPermissions: () => void;
}

/** Save a partial settings update to the server (fire-and-forget). */
function syncToServer(data: UpdateProfileRequest) {
  updateProfile(data).match(
    () => {},
    () => {},
  );
}

/** The tools a permissions record allows, and the ones it denies. */
interface ToolLists {
  allowedTools: string[];
  disallowedTools: string[];
}

/** Derive allowedTools and disallowedTools arrays from the permissions record. */
export function deriveToolLists(permissions: Record<string, ToolPermission>): ToolLists {
  const allowedTools: string[] = [];
  const disallowedTools: string[] = [];
  for (const [tool, perm] of Object.entries(permissions)) {
    if (perm === 'allow') allowedTools.push(tool);
    else if (perm === 'deny') disallowedTools.push(tool);
    // 'ask' tools go in neither list
  }
  return { allowedTools, disallowedTools };
}

export const useSettingsStore = create<SettingsState>()((set, get) => ({
  defaultEditor: 'cursor',
  useInternalEditor: false,
  terminalShell: 'default',
  availableShells: [],
  shellsLoaded: false,
  toolPermissions: { ...DEFAULT_TOOL_PERMISSIONS },
  fontSize: initialPreferences.fontSize,
  uiFont: initialPreferences.uiFont,
  monoFont: initialPreferences.monoFont,
  readingFont: initialPreferences.readingFont,
  terminalFont: initialPreferences.terminalFont,
  codeLigatures: initialPreferences.codeLigatures,
  notificationsEnabled: initialPreferences.notificationsEnabled,
  notificationSoundEnabled: initialPreferences.notificationSoundEnabled,
  hiddenPromptModels: initialPreferences.hiddenPromptModels,
  _initialized: false,

  initializeFromProfile: (profile) => {
    set({
      // SAFETY: the profile's defaultEditor is written only by setDefaultEditor, which takes
      // an Editor; the server stores the string it was sent without checking it.
      defaultEditor: (profile.defaultEditor as Editor) ?? 'cursor',
      useInternalEditor: profile.useInternalEditor ?? false,
      terminalShell: profile.terminalShell ?? 'default',
      // SAFETY: the profile's toolPermissions are written only by the toolPermissions setters
      // below, which send a Record<string, ToolPermission>; the server stores them unchecked.
      toolPermissions: (profile.toolPermissions as Record<string, ToolPermission>) ?? {
        ...DEFAULT_TOOL_PERMISSIONS,
      },
      _initialized: true,
    });
  },

  setDefaultEditor: (editor) => {
    set({ defaultEditor: editor });
    syncToServer({ defaultEditor: editor });
  },
  setUseInternalEditor: (use) => {
    set({ useInternalEditor: use });
    syncToServer({ useInternalEditor: use });
  },
  setTerminalShell: (shell) => {
    set({ terminalShell: shell });
    syncToServer({ terminalShell: shell });
  },
  setFontSize: (size) => {
    portablePreferences.getState().setFontSize(size);
  },
  setUiFont: (font) => {
    portablePreferences.getState().setUiFont(font);
  },
  setMonoFont: (font) => {
    portablePreferences.getState().setMonoFont(font);
  },
  setReadingFont: (font) => {
    portablePreferences.getState().setReadingFont(font);
  },
  setTerminalFont: (font) => {
    portablePreferences.getState().setTerminalFont(font);
  },
  setCodeLigatures: (enabled) => {
    portablePreferences.getState().setCodeLigatures(enabled);
  },
  setNotificationsEnabled: (enabled) => {
    portablePreferences.getState().setNotificationsEnabled(enabled);
  },
  setNotificationSoundEnabled: (enabled) => {
    portablePreferences.getState().setNotificationSoundEnabled(enabled);
  },
  setPromptModelVisible: (combinedKey, visible) => {
    const hidden = new Set(get().hiddenPromptModels);
    if (visible) hidden.delete(combinedKey);
    else hidden.add(combinedKey);
    portablePreferences.getState().setHiddenPromptModels([...hidden]);
  },
  resetPromptModelVisibility: () => {
    // Reset to the default visible set (not all visible)
    const allModels = getAllModelKeys();
    const hiddenModels = allModels.filter((key) => !DEFAULT_VISIBLE_MODELS.has(key));
    portablePreferences.getState().setHiddenPromptModels(hiddenModels);
  },
  fetchAvailableShells: async () => {
    if (get().shellsLoaded) return;
    const result = await systemApi.getAvailableShells();
    if (result.isOk()) {
      set({ availableShells: result.value.shells, shellsLoaded: true });
    }
  },
  setToolPermission: (toolName, permission) =>
    set((state) => {
      const toolPermissions = { ...state.toolPermissions, [toolName]: permission };
      syncToServer({ toolPermissions });
      return { toolPermissions };
    }),
  resetToolPermissions: () => {
    const toolPermissions = { ...DEFAULT_TOOL_PERMISSIONS };
    set({ toolPermissions });
    syncToServer({ toolPermissions });
  },
}));

portablePreferences.subscribe((preferences, previous) => {
  useSettingsStore.setState({
    fontSize: preferences.fontSize,
    uiFont: preferences.uiFont,
    monoFont: preferences.monoFont,
    readingFont: preferences.readingFont,
    terminalFont: preferences.terminalFont,
    codeLigatures: preferences.codeLigatures,
    notificationsEnabled: preferences.notificationsEnabled,
    notificationSoundEnabled: preferences.notificationSoundEnabled,
    hiddenPromptModels: preferences.hiddenPromptModels,
  });
  if (preferences.fontSize !== previous.fontSize) applyFontSize(preferences.fontSize);
  if (fontsChanged(preferences, previous)) applyFontFamilies(preferences);
});

// CSS mutation remains an intentionally renderer-specific effect.
applyFontSize(initialPreferences.fontSize);
applyFontFamilies(initialPreferences, true);

export { editorLabels };

/**
 * Key matchers of the app-wide shortcuts handled by `useGlobalShortcuts`.
 *
 * They live apart from the hook so the terminal can ask whether a key belongs
 * to the app: xterm stops the propagation of every key it turns into terminal
 * input, so a shortcut pressed inside a terminal never reaches the window
 * listener unless the terminal lets it through (`isAppShortcutKey`).
 */
import { TOOLS } from '@/lib/tool-panels/registry';

/** Required modifier state. Omitted modifiers are not checked. */
interface ModifierSpec {
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
  meta?: boolean;
}

function hasModifiers(e: KeyboardEvent, spec: ModifierSpec): boolean {
  if (spec.ctrl !== undefined && e.ctrlKey !== spec.ctrl) return false;
  if (spec.shift !== undefined && e.shiftKey !== spec.shift) return false;
  if (spec.alt !== undefined && e.altKey !== spec.alt) return false;
  if (spec.meta !== undefined && e.metaKey !== spec.meta) return false;
  return true;
}

/** Build a matcher: modifiers match AND `e.key` is one of `keys`. */
function keyCombo(spec: ModifierSpec, ...keys: string[]): (e: KeyboardEvent) => boolean {
  return (e) => hasModifiers(e, spec) && keys.includes(e.key);
}

const ALT_ONLY: ModifierSpec = { alt: true, ctrl: false, meta: false, shift: false };
const CTRL: ModifierSpec = { ctrl: true, shift: false, alt: false };

/** Alt+key of every tool with an `altKey` in the tool catalog, and share. */
const PANEL_TOGGLE_KEYS: readonly string[] = [
  ...TOOLS.flatMap((tool) => (tool.altKey ? [tool.altKey] : [])),
  'h',
];

export const isCommandPaletteKey = (e: KeyboardEvent) =>
  keyCombo(CTRL, 'k')(e) || keyCombo({ ctrl: true, shift: true, alt: false }, 'P', 'p')(e);
export const isFileSearchKey = keyCombo(CTRL, 'p');
export const isShortcutsDialogKey = keyCombo({ ctrl: false, meta: false, alt: false }, '?');
export const isThreadHistoryKey = keyCombo(ALT_ONLY, 'ArrowLeft', 'ArrowRight');
export const isThreadNavKey = keyCombo(ALT_ONLY, ']', '[');
export const isProjectSettingsKey = keyCombo({ ...CTRL, meta: false }, ',');
export const isNewThreadKey = keyCombo(ALT_ONLY, 'n', 'N');
export const isNewScratchThreadKey = keyCombo(ALT_ONLY, 's', 'S');
export const isPanelToggleKey = (e: KeyboardEvent) =>
  hasModifiers(e, ALT_ONLY) && PANEL_TOGGLE_KEYS.includes(e.key.toLowerCase());
export const isThreadSearchKey = keyCombo({ ctrl: true, shift: true, alt: false }, 'L', 'l');
export const isTerminalToggleKey = (e: KeyboardEvent) =>
  e.ctrlKey && (e.key === '`' || e.code === 'Backquote');
/** Ctrl+Alt+B (Cmd+Option+B on macOS) shows or hides the right workbench. The physical
 *  key, since Option+B types a glyph on macOS. */
export const isWorkbenchToggleKey = (e: KeyboardEvent) =>
  e.altKey && (e.ctrlKey || e.metaKey) && !e.shiftKey && e.code === 'KeyB';
/** Ctrl+B (Cmd+B on macOS) shows or hides the left pane. */
export const isNavigatorToggleKey = (e: KeyboardEvent) =>
  (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'b';

/**
 * Whether a key pressed inside a terminal belongs to the app rather than the
 * shell. Every global shortcut qualifies except `?`, which is ordinary typing,
 * and Ctrl+B, which is tmux's prefix.
 * The app wins over the shell's meaning of the same key (Ctrl+K, Ctrl+P,
 * Alt+F, …), as in VS Code's integrated terminal.
 */
export function isAppShortcutKey(e: KeyboardEvent): boolean {
  return (
    isCommandPaletteKey(e) ||
    isFileSearchKey(e) ||
    isThreadHistoryKey(e) ||
    isThreadNavKey(e) ||
    isProjectSettingsKey(e) ||
    isNewThreadKey(e) ||
    isNewScratchThreadKey(e) ||
    isPanelToggleKey(e) ||
    isThreadSearchKey(e) ||
    isTerminalToggleKey(e) ||
    isWorkbenchToggleKey(e)
  );
}

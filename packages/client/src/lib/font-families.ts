import { type FontChoice, installedFontFamily } from '@funny/client-core/stores/preferences';

import { catalogFont, type CatalogFont, type FontCategory } from '@/lib/font-catalog';

/**
 * The four font slots of Settings > Appearance. `reading` (chat messages and
 * rendered markdown) follows `ui` and `terminal` follows `code` while they
 * hold `inherit`.
 */
export type FontSlot = 'ui' | 'reading' | 'code' | 'terminal';

export interface SlotFonts {
  ui: FontChoice;
  reading: FontChoice;
  code: FontChoice;
  terminal: FontChoice;
}

/** The catalog categories each slot offers. */
export const SLOT_CATEGORIES: Record<FontSlot, readonly FontCategory[]> = {
  ui: ['sans'],
  reading: ['sans', 'serif'],
  code: ['mono'],
  terminal: ['mono'],
};

/** Whether a slot needs a monospace font. */
export function isMonospaceSlot(slot: FontSlot): boolean {
  return slot === 'code' || slot === 'terminal';
}

const SYSTEM_SANS =
  "system-ui, -apple-system, 'Segoe UI', Roboto, Ubuntu, Cantarell, 'Helvetica Neue', sans-serif";
const SYSTEM_MONO =
  "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', monospace";
/** The default theme's stacks (`globals.css`), used after a named family. */
const DEFAULT_SANS = "'Geist Sans', 'Geist Sans Fallback', sans-serif";
const DEFAULT_MONO = "'JetBrains Mono', ui-monospace, monospace";

/**
 * The catalog font a choice names, if it suits the slot. A catalog id the slot
 * does not offer (or one this build does not know) names nothing.
 */
export function catalogFontFor(choice: FontChoice, slot: FontSlot): CatalogFont | undefined {
  const font = catalogFont(choice);
  return font && SLOT_CATEGORIES[slot].includes(font.category) ? font : undefined;
}

/**
 * The CSS stack a choice sets for a slot, or `null` to keep the default
 * (`theme`, `inherit`, or a value the slot cannot use). A named family is
 * followed by `fallback`, so a font missing on this computer falls back by
 * itself.
 */
function stackOf(choice: FontChoice, slot: FontSlot, fallback: string): string | null {
  if (choice === 'theme' || choice === 'inherit') return null;
  if (choice === 'system') return isMonospaceSlot(slot) ? SYSTEM_MONO : SYSTEM_SANS;
  const installed = installedFontFamily(choice);
  if (installed !== null) return `"${installed}", ${fallback}`;
  const font = catalogFontFor(choice, slot);
  return font ? `'${font.family}', ${fallback}` : null;
}

/** The values of the font CSS variables; `null` removes the variable. */
export interface FontCssValues {
  /** `--font-sans`: the interface. */
  sans: string | null;
  /** `--font-mono`: code, diffs, code blocks. */
  mono: string | null;
  /** `--font-reading`: chat messages and markdown; unset, they use `--font-sans`. */
  reading: string | null;
}

export function fontCssValues(fonts: SlotFonts): FontCssValues {
  return {
    sans: stackOf(fonts.ui, 'ui', DEFAULT_SANS),
    mono: stackOf(fonts.code, 'code', DEFAULT_MONO),
    reading: stackOf(fonts.reading, 'reading', 'var(--font-sans)'),
  };
}

/**
 * The code font for canvas renderers (Monaco) that take a family string
 * instead of reading CSS. No theme overrides `--font-mono`, so `theme`
 * resolves to its JetBrains Mono default.
 */
export function editorFontFamily(code: FontChoice): string {
  return stackOf(code, 'code', DEFAULT_MONO) ?? DEFAULT_MONO;
}

/** The terminal font for xterm: its own choice, else the code font. */
export function terminalFontFamily(terminal: FontChoice, code: FontChoice): string {
  const codeFamily = editorFontFamily(code);
  return stackOf(terminal, 'terminal', codeFamily) ?? codeFamily;
}

/** The catalog fonts the choices use that still have to be fetched. */
export function catalogFontsToLoad(fonts: SlotFonts): CatalogFont[] {
  const slots: FontSlot[] = ['ui', 'reading', 'code', 'terminal'];
  const used = new Map<string, CatalogFont>();
  for (const slot of slots) {
    const font = catalogFontFor(fonts[slot], slot);
    if (font?.load) used.set(font.id, font);
  }
  return [...used.values()];
}

/** The first family of each slot's stack, for `document.fonts.load`. */
export function primaryFamilies(fonts: SlotFonts): string[] {
  const families = new Set<string>();
  const slots: FontSlot[] = ['ui', 'reading', 'code', 'terminal'];
  for (const slot of slots) {
    const choice = fonts[slot];
    const family = installedFontFamily(choice) ?? catalogFontFor(choice, slot)?.family;
    if (family) families.add(family);
  }
  return [...families];
}

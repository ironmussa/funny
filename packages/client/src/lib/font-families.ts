import type { MonoFontPreference, UiFontPreference } from '@funny/client-core/stores/preferences';

/**
 * CSS font stacks of the font choices in Settings > Appearance. Every named
 * font is bundled with `@fontsource` (imported in `main.tsx`). `theme` has no
 * stack: the active theme's `--font-sans` / `--font-mono` apply.
 */
export const UI_FONT_STACKS: Record<Exclude<UiFontPreference, 'theme'>, string> = {
  geist: "'Geist Sans', 'Geist Sans Fallback', sans-serif",
  noto: "'Noto Sans', sans-serif",
  system:
    "system-ui, -apple-system, 'Segoe UI', Roboto, Ubuntu, Cantarell, 'Helvetica Neue', sans-serif",
};

export const MONO_FONT_STACKS: Record<Exclude<MonoFontPreference, 'theme'>, string> = {
  'jetbrains-mono': "'JetBrains Mono', ui-monospace, monospace",
  'geist-mono': "'Geist Mono', ui-monospace, monospace",
  'noto-sans-mono': "'Noto Sans Mono', ui-monospace, monospace",
  system: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', monospace",
};

/** Display names of the font choices (proper names, not translated). */
export const UI_FONT_LABELS: Record<Exclude<UiFontPreference, 'theme'>, string> = {
  geist: 'Geist Sans',
  noto: 'Noto Sans',
  system: 'System',
};

export const MONO_FONT_LABELS: Record<Exclude<MonoFontPreference, 'theme'>, string> = {
  'jetbrains-mono': 'JetBrains Mono',
  'geist-mono': 'Geist Mono',
  'noto-sans-mono': 'Noto Sans Mono',
  system: 'System',
};

/** The interface font stack a preference sets, or `null` to keep the theme's. */
export function uiFontStack(preference: UiFontPreference): string | null {
  return preference === 'theme' ? null : UI_FONT_STACKS[preference];
}

/** The monospace font stack a preference sets, or `null` to keep the theme's. */
export function monoFontStack(preference: MonoFontPreference): string | null {
  return preference === 'theme' ? null : MONO_FONT_STACKS[preference];
}

/**
 * The monospace font family for canvas renderers (Monaco, xterm) that take a
 * family string instead of reading CSS. No theme overrides `--font-mono`, so
 * `theme` resolves to its JetBrains Mono default.
 */
export function editorFontFamily(preference: MonoFontPreference): string {
  return monoFontStack(preference) ?? MONO_FONT_STACKS['jetbrains-mono'];
}

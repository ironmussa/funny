import type { FontCssValues } from '@/lib/font-families';

/**
 * Set (or clear, with `null`) the font variables on the root element. Inline
 * variables win over the theme classes on `<html>`; clearing them gives the
 * theme's fonts back.
 */
export function applyWebFontFamilies(fonts: FontCssValues, codeLigatures: boolean): void {
  const style = document.documentElement.style;
  setOrClear(style, '--font-sans', fonts.sans);
  // The file explorer has its own monospace variable that some themes override;
  // an explicit monospace choice applies there too.
  setOrClear(style, '--font-mono', fonts.mono);
  setOrClear(style, '--font-mono-explorer', fonts.mono);
  setOrClear(style, '--font-reading', fonts.reading);
  style.setProperty('--font-code-ligatures', codeLigatures ? 'normal' : 'none');
}

function setOrClear(style: CSSStyleDeclaration, name: string, value: string | null): void {
  if (value) style.setProperty(name, value);
  else style.removeProperty(name);
}

/**
 * Fetch the catalog fonts' `@font-face` rules, then the font files of the
 * named families, so a slot switches once its font is ready instead of
 * drawing the fallback first. A family that is not installed resolves with
 * nothing loaded; a failed fetch is ignored (the stack falls back).
 */
export async function loadWebFonts(
  loaders: ReadonlyArray<() => Promise<void>>,
  families: readonly string[],
): Promise<void> {
  await Promise.allSettled(loaders.map((load) => load()));
  if (typeof document === 'undefined' || !document.fonts?.load) return;
  await Promise.allSettled(
    families.flatMap((family) => [
      document.fonts.load(`400 16px "${family}"`),
      document.fonts.load(`700 16px "${family}"`),
    ]),
  );
}

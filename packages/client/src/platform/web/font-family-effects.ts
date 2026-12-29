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

const INTERFACE_WEIGHTS = [400, 500, 600];
const CODE_WEIGHTS = [400, 600];

/**
 * Fetch the font files of the active interface and code fonts at start. The
 * browser asks for a file when a text first uses it: the first thread with
 * inline code was drawn with the fallback, whose lines are taller, and moved
 * by a few pixels when the file arrived.
 */
export function preloadActiveFonts(): void {
  if (!document.fonts?.load) return;
  const style = getComputedStyle(document.documentElement);
  const load = (variable: string, weights: readonly number[]) => {
    const stack = style.getPropertyValue(variable).trim();
    if (!stack) return;
    for (const weight of weights) {
      // A file that cannot be fetched leaves the fallback, as without the preload.
      document.fonts.load(`${weight} 16px ${stack}`).catch(() => {});
    }
  };
  load('--font-sans', INTERFACE_WEIGHTS);
  load('--font-mono', CODE_WEIGHTS);
}

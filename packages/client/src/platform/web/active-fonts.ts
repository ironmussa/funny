/**
 * The fonts in use, read from the CSS variables, for what cannot read CSS itself:
 * Monaco, xterm and the text measurements. The theme's fonts and the user's choices
 * both end in these variables, so no font is named anywhere else.
 */
export type FontVariable = '--font-sans' | '--font-mono' | '--font-reading';

const FALLBACK: Record<FontVariable, string> = {
  '--font-sans': 'sans-serif',
  '--font-mono': 'monospace',
  '--font-reading': 'sans-serif',
};

/** The stacks read since `<html>` last changed. */
const stacks = new Map<FontVariable, string>();
const listeners = new Set<() => void>();
let observer: MutationObserver | null = null;

/** The theme is a class on `<html>` and the user's fonts are its inline style. */
function watchRoot(): void {
  if (observer || typeof MutationObserver === 'undefined') return;
  observer = new MutationObserver(() => {
    stacks.clear();
    for (const listener of listeners) listener();
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'style'],
  });
}

/** The font stack a variable holds now. An unset `--font-reading` is the interface's. */
export function activeFontStack(variable: FontVariable): string {
  if (typeof document === 'undefined') return FALLBACK[variable];
  watchRoot();
  const known = stacks.get(variable);
  if (known) return known;
  const style = getComputedStyle(document.documentElement);
  const read = (name: FontVariable) => style.getPropertyValue(name).trim();
  const stack = read(variable) || (variable === '--font-reading' ? read('--font-sans') : '');
  // Not kept while the stylesheet has not loaded.
  if (!stack) return FALLBACK[variable];
  stacks.set(variable, stack);
  return stack;
}

/** Calls `listener` when the theme or a font choice may have changed the fonts. */
export function subscribeActiveFonts(listener: () => void): () => void {
  watchRoot();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

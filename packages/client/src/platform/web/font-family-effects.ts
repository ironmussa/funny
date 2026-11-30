/**
 * Set (or clear, with `null`) the interface and monospace font variables on
 * the root element. Inline variables win over the theme classes on `<html>`;
 * clearing them gives the theme's fonts back.
 */
export function applyWebFontFamilies(fonts: { sans: string | null; mono: string | null }): void {
  const style = document.documentElement.style;
  setOrClear(style, '--font-sans', fonts.sans);
  // The file explorer has its own monospace variable that some themes override;
  // an explicit monospace choice applies there too.
  setOrClear(style, '--font-mono', fonts.mono);
  setOrClear(style, '--font-mono-explorer', fonts.mono);
}

function setOrClear(style: CSSStyleDeclaration, name: string, value: string | null): void {
  if (value) style.setProperty(name, value);
  else style.removeProperty(name);
}

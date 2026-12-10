import type { FontSizePreference } from '@funny/client-core/stores/preferences';

export interface FontSizeCssValues {
  root: string;
  diff: number;
  diffRow: number;
  code: number;
  /** The chips' text, icon and height (px): `chip-text`, `icon-chip`, `h-chip`. */
  chip: { font: number; icon: number; height: number };
}

export function applyWebFontSize(
  size: FontSizePreference,
  values: Record<FontSizePreference, FontSizeCssValues>,
): void {
  const selected = values[size];
  document.documentElement.style.fontSize = selected.root;
  document.documentElement.style.setProperty('--diff-font-size', `${selected.diff}px`);
  document.documentElement.style.setProperty('--diff-row-height', `${selected.diffRow}px`);
  document.documentElement.style.setProperty('--code-font-size', `${selected.code}px`);
  document.documentElement.style.setProperty('--chip-font-size', `${selected.chip.font}px`);
  document.documentElement.style.setProperty('--chip-icon-size', `${selected.chip.icon}px`);
  document.documentElement.style.setProperty('--chip-height', `${selected.chip.height}px`);
}

/**
 * Font checks measured on a canvas. `document.fonts.check()` cannot tell
 * whether a family is installed (it answers true for any family it has no
 * face for), so these compare text widths instead.
 */

/** The part of a 2D canvas context the checks use. */
export interface TextMeasurer {
  font: string;
  measureText(text: string): { width: number };
}

const GENERICS = ['monospace', 'serif', 'sans-serif'] as const;
const PROBE_TEXT = 'mmmmmmmmmmlli10O@#WQ fjord';
const PROBE_SIZE = 32;

function quoted(family: string): string {
  return `"${family.replace(/["\\]/g, '')}"`;
}

function widthOf(measurer: TextMeasurer, font: string, text: string): number {
  measurer.font = font;
  return measurer.measureText(text).width;
}

/**
 * Whether `family` is available here: text in `"family", <generic>` measures
 * differently from `<generic>` alone for at least one generic family. A font
 * whose metrics match all three generics reads as missing, which only shows a
 * warning: rendering always keeps a fallback.
 */
export function isFamilyAvailable(measurer: TextMeasurer, family: string): boolean {
  for (const generic of GENERICS) {
    const baseline = widthOf(measurer, `${PROBE_SIZE}px ${generic}`, PROBE_TEXT);
    const candidate = widthOf(
      measurer,
      `${PROBE_SIZE}px ${quoted(family)}, ${generic}`,
      PROBE_TEXT,
    );
    if (Math.abs(candidate - baseline) > 0.01) return true;
  }
  return false;
}

const MONO_GLYPHS = ['i', 'M', 'W', '0', '@', '.', 'l', 'm'] as const;
const MONO_VARIANTS = ['400', '700'] as const;

/**
 * Whether `family` is monospace: every probe glyph advances by the same width,
 * in regular and bold. A missing family measures the `monospace` fallback,
 * which passes; check availability first when that matters.
 */
export function isMonospaceFamily(measurer: TextMeasurer, family: string): boolean {
  for (const weight of MONO_VARIANTS) {
    const font = `${weight} ${PROBE_SIZE}px ${quoted(family)}, monospace`;
    const widths = MONO_GLYPHS.map((glyph) => widthOf(measurer, font, glyph));
    const first = widths[0];
    if (widths.some((width) => Math.abs(width - first) > 0.01)) return false;
  }
  return true;
}

let sharedMeasurer: TextMeasurer | null | undefined;

/** A canvas context for the checks, or `null` where there is no canvas. */
export function canvasMeasurer(): TextMeasurer | null {
  if (sharedMeasurer !== undefined) return sharedMeasurer;
  sharedMeasurer =
    typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  return sharedMeasurer;
}

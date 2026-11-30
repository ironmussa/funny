import { describe, expect, test } from 'bun:test';

import { isFamilyAvailable, isMonospaceFamily, type TextMeasurer } from '@/lib/font-detection';

/**
 * A fake canvas: a family it "has" draws every character `width` wide (or per
 * glyph from `glyphs`); anything else draws in the generic fallback, whose
 * width depends on the generic.
 */
function fakeMeasurer(
  installed: Record<string, { width?: number; glyphs?: Record<string, number> }>,
) {
  const generic: Record<string, number> = { monospace: 10, serif: 9, 'sans-serif': 8 };
  const measurer: TextMeasurer = {
    font: '',
    measureText(text) {
      const families = this.font
        .replace(/^\d+ /, '')
        .replace(/^\d+px /, '')
        .split(',')
        .map((family) => family.trim().replace(/^"|"$/g, ''));
      const found = families.find((family) => installed[family] || generic[family]);
      const metrics = found ? installed[found] : undefined;
      const width = [...text].reduce((sum, char) => {
        if (metrics?.glyphs?.[char] !== undefined) return sum + metrics.glyphs[char];
        if (metrics?.width !== undefined) return sum + metrics.width;
        return sum + (generic[found ?? 'monospace'] ?? 10);
      }, 0);
      return { width };
    },
  };
  return measurer;
}

describe('font detection', () => {
  test('an installed family measures differently from the generic fallbacks', () => {
    const measurer = fakeMeasurer({ 'Fira Code': { width: 11 } });
    expect(isFamilyAvailable(measurer, 'Fira Code')).toBe(true);
    expect(isFamilyAvailable(measurer, 'Not Installed')).toBe(false);
  });

  test('a monospace family has one advance for every glyph', () => {
    const measurer = fakeMeasurer({
      'Fira Code': { width: 11 },
      Arial: { width: 9, glyphs: { i: 3, l: 3, '.': 3, W: 13, M: 12, m: 12 } },
    });
    expect(isMonospaceFamily(measurer, 'Fira Code')).toBe(true);
    expect(isMonospaceFamily(measurer, 'Arial')).toBe(false);
  });

  test('a family name cannot break out of its quotes', () => {
    const measurer = fakeMeasurer({ Evil: { width: 11 } });
    measurer.measureText = function (text) {
      expect(this.font).not.toContain('""');
      return { width: text.length };
    };
    isFamilyAvailable(measurer, 'Evil"');
  });
});

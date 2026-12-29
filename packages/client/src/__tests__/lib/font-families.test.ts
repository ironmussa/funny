import { describe, expect, test } from 'bun:test';

import { FONT_CATALOG } from '@/lib/font-catalog';
import {
  catalogFontsToLoad,
  editorFontFamily,
  fontCssValues,
  primaryFamilies,
  terminalFontFamily,
  type SlotFonts,
} from '@/lib/font-families';

const DEFAULTS: SlotFonts = { ui: 'theme', reading: 'inherit', code: 'theme', terminal: 'inherit' };

describe('font slots', () => {
  test('the defaults set no variable and keep the theme fonts', () => {
    expect(fontCssValues(DEFAULTS)).toEqual({ sans: null, mono: null, reading: null });
    expect(editorFontFamily('theme')).toBe("'JetBrains Mono', ui-monospace, monospace");
    expect(terminalFontFamily('inherit', 'theme')).toBe(editorFontFamily('theme'));
  });

  test('the ids saved before this change keep their font', () => {
    const values = fontCssValues({ ...DEFAULTS, ui: 'noto', code: 'geist-mono' });
    expect(values.sans).toStartWith("'Noto Sans',");
    expect(values.mono).toStartWith("'Geist Mono',");
    expect(fontCssValues({ ...DEFAULTS, ui: 'system' }).sans).toStartWith('system-ui');
  });

  test('an installed family falls back to the slot default', () => {
    expect(fontCssValues({ ...DEFAULTS, code: 'family:Berkeley Mono' }).mono).toBe(
      '"Berkeley Mono", \'JetBrains Mono\', ui-monospace, monospace',
    );
    // The reading font falls back to the interface font.
    expect(fontCssValues({ ...DEFAULTS, reading: 'family:Charter' }).reading).toBe(
      '"Charter", var(--font-sans)',
    );
  });

  test('the terminal follows the code font until it is set, then falls back to it', () => {
    expect(terminalFontFamily('inherit', 'fira-code')).toBe(editorFontFamily('fira-code'));
    expect(terminalFontFamily('family:MesloLGS NF', 'fira-code')).toBe(
      `"MesloLGS NF", ${editorFontFamily('fira-code')}`,
    );
  });

  test('a catalog font a slot does not offer is ignored', () => {
    // Literata is a serif: fine for reading, not for code.
    expect(fontCssValues({ ...DEFAULTS, reading: 'literata' }).reading).toStartWith(
      "'Literata Variable'",
    );
    expect(fontCssValues({ ...DEFAULTS, code: 'literata' }).mono).toBeNull();
    expect(fontCssValues({ ...DEFAULTS, ui: 'unknown-font' }).sans).toBeNull();
  });

  test('the Google fonts are offered for the interface and for code', () => {
    const fonts: SlotFonts = { ...DEFAULTS, ui: 'google-sans', code: 'google-sans-code' };
    expect(fontCssValues(fonts).sans).toStartWith("'Google Sans Variable',");
    expect(fontCssValues(fonts).mono).toStartWith("'Google Sans Code Variable',");
    expect(catalogFontsToLoad(fonts).map((font) => font.id)).toEqual([
      'google-sans',
      'google-sans-code',
    ]);
  });

  test('only the catalog fonts in use are fetched, once each', () => {
    const fonts: SlotFonts = {
      ui: 'inter',
      reading: 'inter',
      code: 'fira-code',
      terminal: 'inherit',
    };
    expect(catalogFontsToLoad(fonts).map((font) => font.id)).toEqual(['inter', 'fira-code']);
    // Theme fonts are always bundled.
    expect(catalogFontsToLoad({ ...DEFAULTS, ui: 'geist', code: 'jetbrains-mono' })).toEqual([]);
    expect(primaryFamilies({ ...fonts, terminal: 'family:MesloLGS NF' })).toEqual([
      'Inter Variable',
      'Fira Code Variable',
      'MesloLGS NF',
    ]);
  });

  test('every catalog id is unique and every non-theme font has a loader', () => {
    const ids = FONT_CATALOG.map((font) => font.id);
    expect(new Set(ids).size).toBe(ids.length);
    const themeFonts = ['geist', 'noto', 'jetbrains-mono', 'geist-mono', 'noto-sans-mono'];
    for (const font of FONT_CATALOG) {
      expect(Boolean(font.load)).toBe(!themeFonts.includes(font.id));
    }
  });
});

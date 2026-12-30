/**
 * The bundled fonts offered in Settings > Appearance. The theme fonts (Geist,
 * Noto and their monospace pairs) are imported in `main.tsx` because themes name them in
 * `globals.css`; every other catalog font is its own chunk, fetched by `load`
 * only when a slot uses it.
 */
export type FontCategory = 'sans' | 'serif' | 'mono';

export interface CatalogFont {
  id: string;
  /** Proper name shown in the picker (not translated). */
  label: string;
  category: FontCategory;
  /** The family name its `@font-face` rules declare. */
  family: string;
  /** Fetch its `@font-face` rules. Absent for the theme fonts, which are always present. */
  load?: () => Promise<void>;
}

export const FONT_CATALOG: readonly CatalogFont[] = [
  { id: 'geist', label: 'Geist Sans', category: 'sans', family: 'Geist Sans' },
  {
    id: 'inter',
    label: 'Inter',
    category: 'sans',
    family: 'Inter Variable',
    load: async () => {
      await import('@fontsource-variable/inter/index.css');
    },
  },
  {
    id: 'ibm-plex-sans',
    label: 'IBM Plex Sans',
    category: 'sans',
    family: 'IBM Plex Sans Variable',
    load: async () => {
      await import('@fontsource-variable/ibm-plex-sans/index.css');
    },
  },
  {
    id: 'google-sans',
    label: 'Google Sans',
    category: 'sans',
    family: 'Google Sans Variable',
    load: async () => {
      await import('@fontsource-variable/google-sans/index.css');
    },
  },
  { id: 'noto', label: 'Noto Sans', category: 'sans', family: 'Noto Sans' },
  {
    id: 'literata',
    label: 'Literata',
    category: 'serif',
    family: 'Literata Variable',
    load: async () => {
      await import('@fontsource-variable/literata/index.css');
    },
  },
  {
    id: 'jetbrains-mono',
    label: 'JetBrains Mono',
    category: 'mono',
    family: 'JetBrains Mono',
    load: async () => {
      await import('@fontsource/jetbrains-mono/latin.css');
    },
  },
  { id: 'geist-mono', label: 'Geist Mono', category: 'mono', family: 'Geist Mono' },
  {
    id: 'fira-code',
    label: 'Fira Code',
    category: 'mono',
    family: 'Fira Code Variable',
    load: async () => {
      await import('@fontsource-variable/fira-code/index.css');
    },
  },
  {
    id: 'cascadia-code',
    label: 'Cascadia Code',
    category: 'mono',
    family: 'Cascadia Code Variable',
    load: async () => {
      await import('@fontsource-variable/cascadia-code/index.css');
    },
  },
  {
    id: 'source-code-pro',
    label: 'Source Code Pro',
    category: 'mono',
    family: 'Source Code Pro Variable',
    load: async () => {
      await import('@fontsource-variable/source-code-pro/index.css');
    },
  },
  {
    id: 'google-sans-code',
    label: 'Google Sans Code',
    category: 'mono',
    family: 'Google Sans Code Variable',
    load: async () => {
      await import('@fontsource-variable/google-sans-code/index.css');
    },
  },
  {
    id: 'ibm-plex-mono',
    label: 'IBM Plex Mono',
    category: 'mono',
    family: 'IBM Plex Mono',
    load: async () => {
      await import('@fontsource/ibm-plex-mono/latin.css');
    },
  },
  {
    id: 'iosevka',
    label: 'Iosevka',
    category: 'mono',
    family: 'Iosevka',
    load: async () => {
      await Promise.all([
        import('@fontsource/iosevka/latin-400.css'),
        import('@fontsource/iosevka/latin-700.css'),
      ]);
    },
  },
  { id: 'noto-sans-mono', label: 'Noto Sans Mono', category: 'mono', family: 'Noto Sans Mono' },
];

const BY_ID = new Map(FONT_CATALOG.map((font) => [font.id, font]));

export function catalogFont(id: string): CatalogFont | undefined {
  return BY_ID.get(id);
}

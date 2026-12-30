import { useActiveFont } from '@/hooks/use-active-font';
import { useSettingsStore } from '@/stores/settings-store';

/** Monaco's font options from Settings > Appearance. */
export interface EditorFontOptions {
  fontFamily: string;
  fontLigatures: boolean;
}

/** Monaco's font options: the code font in use (the theme's or the user's) and ligatures. */
export function useEditorFont(): EditorFontOptions {
  const fontFamily = useActiveFont('--font-mono');
  const fontLigatures = useSettingsStore((s) => s.codeLigatures);
  return { fontFamily, fontLigatures };
}

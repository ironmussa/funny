import { editorFontFamily } from '@/lib/font-families';
import { useSettingsStore } from '@/stores/settings-store';

/** Monaco's font options from Settings > Appearance. */
export interface EditorFontOptions {
  fontFamily: string;
  fontLigatures: boolean;
}

/** Monaco's font options from Settings > Appearance: the code font and ligatures. */
export function useEditorFont(): EditorFontOptions {
  const codeFont = useSettingsStore((s) => s.monoFont);
  const fontLigatures = useSettingsStore((s) => s.codeLigatures);
  return { fontFamily: editorFontFamily(codeFont), fontLigatures };
}

import { create } from 'zustand';

import { toast } from '@/components/ui/toast';
import { systemApi } from '@/lib/api/system';

interface OpenFileOptions {
  /** Used when the file does not exist yet (e.g. first-time ~/.claude/settings.json). */
  defaultContent?: string;
  ifNotFound?: (message: string) => boolean;
  /** Optional 1-indexed line number to reveal when the editor opens. */
  line?: number;
}

interface InternalEditorState {
  isOpen: boolean;
  filePath: string | null;
  initialContent: string | null;
  initialLine: number | null;
  openFile: (path: string, options?: OpenFileOptions) => Promise<void>;
  /**
   * Open a file handled by a `binary` visualizer (image, Parquet, …) WITHOUT
   * fetching its contents as text — that read would corrupt binary data. The
   * dialog renders the visualizer from the raw-bytes `src` URL instead, so
   * `initialContent` is left empty.
   */
  openBinaryFile: (path: string) => void;
  closeEditor: () => void;
}

export const useInternalEditorStore = create<InternalEditorState>((set) => ({
  isOpen: false,
  filePath: null,
  initialContent: null,
  initialLine: null,
  openFile: async (path, options) => {
    const result = await systemApi.readFile(path);
    if (result.isOk()) {
      set({
        isOpen: true,
        filePath: path,
        initialContent: result.value.content,
        initialLine: options?.line ?? null,
      });
      return;
    }

    if (options?.defaultContent && options.ifNotFound?.(result.error.message)) {
      set({
        isOpen: true,
        filePath: path,
        initialContent: options.defaultContent,
        initialLine: options?.line ?? null,
      });
      return;
    }

    toast.error('Failed to open file', {
      description: result.error.message,
    });
  },
  openBinaryFile: (path) =>
    set({ isOpen: true, filePath: path, initialContent: '', initialLine: null }),
  closeEditor: () =>
    set({ isOpen: false, filePath: null, initialContent: null, initialLine: null }),
}));

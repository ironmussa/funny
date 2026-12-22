import { create } from 'zustand';

import { toast } from '@/components/ui/toast';
import { browseApi } from '@/lib/api/browse';
import { systemApi } from '@/lib/api/system';

interface OpenFileOptions {
  /** Used when the file does not exist yet (e.g. first-time ~/.claude/settings.json). */
  defaultContent?: string;
  ifNotFound?: (message: string) => boolean;
  /** Optional 1-indexed line number to reveal when the editor opens. */
  line?: number;
  /** Workspace root to search when a shortened relative path wasn't found at the root. */
  basePath?: string | null;
}

/**
 * When a message links a shortened monorepo path (e.g. `components/Foo.tsx`
 * instead of `packages/client/src/components/Foo.tsx`), look up the unique
 * suffix match under `basePath` so the preview still opens the real file.
 */
async function resolveShortenedPath(path: string, basePath: string): Promise<string | null> {
  const normalizedBase = basePath.replace(/\/+$/, '');
  const prefix = `${normalizedBase}/`;
  if (!path.startsWith(prefix)) return null;
  const suffix = path.slice(prefix.length);
  if (!suffix) return null;
  const search = await browseApi.searchFiles({ path: normalizedBase }, suffix, 10);
  if (search.isErr()) return null;
  const target = `/${suffix}`;
  const exact = search.value.matches.find((m) => m.path === suffix || m.path.endsWith(target));
  return exact ? `${normalizedBase}/${exact.path}` : null;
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

    if (options?.basePath) {
      const resolved = await resolveShortenedPath(path, options.basePath);
      if (resolved) {
        const retry = await systemApi.readFile(resolved);
        if (retry.isOk()) {
          set({
            isOpen: true,
            filePath: resolved,
            initialContent: retry.value.content,
            initialLine: options?.line ?? null,
          });
          return;
        }
      }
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

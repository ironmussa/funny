import type { ImageAttachment } from '@funny/shared';
import type { JSONContent } from '@tiptap/react';
import { create } from 'zustand';

import { createClientLogger } from '@/lib/client-logger';

const log = createClientLogger('drafts');

interface ThreadDraft {
  /** @deprecated Legacy string-based prompt — kept for backward compat with existing drafts */
  prompt?: string;
  /** TipTap editor JSONContent for rich draft persistence */
  editorContent?: JSONContent;
  images?: ImageAttachment[];
  /** @deprecated File references are now inline in editorContent */
  selectedFiles?: string[];
  commitTitle?: string;
  commitBody?: string;
}

interface DraftState {
  drafts: Record<string, ThreadDraft>;
  /** Save TipTap editor content as draft */
  setEditorDraft: (threadId: string, editorContent: JSONContent, images: ImageAttachment[]) => void;
  /** @deprecated Legacy setter — kept for backward compat */
  setPromptDraft: (
    threadId: string,
    prompt: string,
    images: ImageAttachment[],
    selectedFiles: string[],
  ) => void;
  setCommitDraft: (threadId: string, title: string, body: string) => void;
  clearPromptDraft: (threadId: string) => void;
  clearCommitDraft: (threadId: string) => void;
}

/** Check if a TipTap JSONContent is effectively empty */
function isEditorContentEmpty(content: JSONContent): boolean {
  if (!content.content || content.content.length === 0) return true;
  // A doc with a single empty paragraph is considered empty
  if (
    content.content.length === 1 &&
    content.content[0].type === 'paragraph' &&
    (!content.content[0].content || content.content[0].content.length === 0)
  ) {
    return true;
  }
  return false;
}

const CARRIED_DRAFTS_KEY = 'funny:carried-drafts';

/** The drafts `reloadKeepingDrafts` left for this page. Taken once. */
export function takeCarriedDrafts(storage: Storage): DraftState['drafts'] {
  const saved = storage.getItem(CARRIED_DRAFTS_KEY);
  if (saved === null) return {};
  storage.removeItem(CARRIED_DRAFTS_KEY);
  // SAFETY: only `reloadKeepingDrafts` writes this key, from the same state.
  return JSON.parse(saved) as DraftState['drafts'];
}

type DraftKey = keyof ThreadDraft;
const PROMPT_KEYS: DraftKey[] = ['prompt', 'editorContent', 'images', 'selectedFiles'];
const COMMIT_KEYS: DraftKey[] = ['commitTitle', 'commitBody'];

export const useDraftStore = create<DraftState>((set, get) => {
  function clearFields(threadId: string, keys: DraftKey[]): void {
    const { drafts } = get();
    const existing = drafts[threadId];
    if (!existing) return;
    const rest = { ...existing };
    for (const k of keys) delete rest[k];
    if (Object.keys(rest).length === 0) {
      const { [threadId]: _, ...remaining } = drafts;
      set({ drafts: remaining });
    } else {
      set({ drafts: { ...drafts, [threadId]: rest } });
    }
  }

  function mergeDraft(threadId: string, fields: Partial<ThreadDraft>): void {
    set((state) => ({
      drafts: {
        ...state.drafts,
        [threadId]: { ...state.drafts[threadId], ...fields },
      },
    }));
  }

  return {
    // Only a development page reloads itself with drafts to keep.
    drafts: import.meta.hot ? takeCarriedDrafts(window.sessionStorage) : {},

    setEditorDraft: (threadId, editorContent, images) => {
      if (isEditorContentEmpty(editorContent) && images.length === 0) {
        clearFields(threadId, PROMPT_KEYS);
        return;
      }
      mergeDraft(threadId, {
        editorContent,
        images,
        prompt: undefined,
        selectedFiles: undefined,
      });
    },

    setPromptDraft: (threadId, prompt, images, selectedFiles) => {
      if (!prompt && images.length === 0 && selectedFiles.length === 0) {
        clearFields(threadId, ['prompt', 'images', 'selectedFiles']);
        return;
      }
      mergeDraft(threadId, { prompt, images, selectedFiles });
    },

    setCommitDraft: (threadId, title, body) => {
      if (!title && !body) {
        clearFields(threadId, COMMIT_KEYS);
        return;
      }
      mergeDraft(threadId, { commitTitle: title, commitBody: body });
    },

    clearPromptDraft: (threadId) => clearFields(threadId, PROMPT_KEYS),
    clearCommitDraft: (threadId) => clearFields(threadId, COMMIT_KEYS),
  };
});

const composers = new Set<() => void>();

/** Registers how a mounted composer saves what is typed in it; returns the removal. */
export function registerComposerDraft(save: () => void): () => void {
  composers.add(save);
  return () => composers.delete(save);
}

/**
 * Reloads a development page without losing unsent text: drafts live in memory,
 * and a composer only saves its own when it closes.
 */
export function reloadKeepingDrafts(
  storage: Storage = window.sessionStorage,
  reload: () => void = () => window.location.reload(),
): void {
  for (const save of composers) save();
  try {
    storage.setItem(CARRIED_DRAFTS_KEY, JSON.stringify(useDraftStore.getState().drafts));
  } catch (error) {
    // Attached images can exceed what the storage holds.
    log.warn('drafts not kept over the reload', { error: String(error) });
  }
  reload();
}

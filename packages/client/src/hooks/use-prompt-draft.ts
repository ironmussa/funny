import { useEffect, useRef, type MutableRefObject, type RefObject } from 'react';

import type { PromptEditorHandle } from '@/components/prompt-editor/PromptEditor';
import type { PromptAttachmentsHandle } from '@/components/prompt-input/use-prompt-attachments';
import { opensOnScreenKeyboard } from '@/hooks/use-mobile';
import { useStableCallback } from '@/hooks/use-stable-callback';
import { isThreadFocused } from '@/lib/thread-focus';
import { registerComposerDraft, useDraftStore } from '@/stores/draft-store';

type Draft = ReturnType<typeof useDraftStore.getState>['drafts'][string];

/** The text the user left unsent in a thread's composer. */
function unsentContent(draft: Draft | undefined) {
  return draft?.editorContent || draft?.prompt || undefined;
}

/**
 * Loads a thread's saved images into the composer. On the first run (mount)
 * the composer keeps its `initialImages` unless the draft has images of its own.
 */
function restoreDraftImages(
  attachments: PromptAttachmentsHandle | null,
  draft: Draft | undefined,
  isMount: boolean,
) {
  const images = draft?.images ?? [];
  if (isMount && images.length === 0) return;
  attachments?.reset(images);
}

/** Saves the previous thread's draft (editor + images) and loads the next thread's. */
function swapDraftOnThreadChange(
  editor: PromptEditorHandle | null,
  attachments: PromptAttachmentsHandle | null,
  prevId: string | null | undefined,
  nextId: string | undefined,
  saveDraft: (threadId: string) => void,
  initialPrompt: string | undefined,
) {
  if (prevId && prevId !== nextId) saveDraft(prevId);

  if (nextId && nextId !== prevId) {
    const draft = useDraftStore.getState().drafts[nextId];
    const content = unsentContent(draft) || initialPrompt;
    if (content) editor?.setContent(content);
    else editor?.clear();
    restoreDraftImages(attachments, draft, prevId === null);
  } else if (!nextId && prevId) {
    editor?.clear();
    attachments?.reset([]);
  }
}

/**
 * Saves the draft when the prompt unmounts or the page reloads itself. It reads
 * the refs' values then on purpose: the thread, attachments and submitted flag
 * that are current, not the ones from when the effect ran.
 */
function saveUnsentDraft(
  editor: PromptEditorHandle | null,
  refs: {
    hasSubmittedRef: MutableRefObject<boolean>;
    threadIdRef: MutableRefObject<string | undefined>;
    attachmentsRef: RefObject<PromptAttachmentsHandle | null>;
  },
  setEditorDraft: ReturnType<typeof useDraftStore.getState>['setEditorDraft'],
) {
  if (refs.hasSubmittedRef.current) return;
  const threadId = refs.threadIdRef.current;
  const editorJSON = threadId ? editor?.getJSON() : undefined;
  const images = refs.attachmentsRef.current?.getImages() ?? [];
  if (threadId && editorJSON) setEditorDraft(threadId, editorJSON, images);
}

/** Re-focuses the editor on thread switch and whenever the agent goes idle. */
function useEditorAutoFocus(
  editorRef: RefObject<PromptEditorHandle | null>,
  threadId: string | undefined,
  running: boolean,
  loading: boolean,
) {
  useEffect(() => {
    if (opensOnScreenKeyboard()) return;
    // A grid column mounts its prompt when its thread loads or scrolls into
    // view: only the one the user is on (or a new thread's composer) may take
    // the caret from the prompt being typed in.
    if (!threadId || isThreadFocused(threadId)) editorRef.current?.focus();
    else editorRef.current?.focusIfFree();
  }, [editorRef, threadId]);
  // The agent finishing or the thread loading happen on their own, maybe while
  // the user types in another thread's prompt: never take the caret from it.
  useEffect(() => {
    if (!running) editorRef.current?.focusIfFree();
  }, [editorRef, running]);
  useEffect(() => {
    if (!loading) editorRef.current?.focusIfFree();
  }, [editorRef, loading]);
}

/**
 * Per-thread draft persistence for the composer (editor content and image
 * attachments): save on thread switch and unmount (unless the prompt was just
 * submitted), restore on switch. Text-file attachments are not kept in drafts;
 * they are dropped on switch so they never follow the user to another thread.
 */
export function usePromptDraft({
  editorRef,
  attachmentsRef,
  effectiveThreadId,
  threadIdRef,
  stopRecordingRef,
  initialPromptProp,
  running,
  loading,
}: {
  editorRef: RefObject<PromptEditorHandle | null>;
  attachmentsRef: RefObject<PromptAttachmentsHandle | null>;
  effectiveThreadId: string | undefined;
  threadIdRef: MutableRefObject<string | undefined>;
  stopRecordingRef: MutableRefObject<() => void>;
  initialPromptProp?: string;
  running: boolean;
  loading: boolean;
}) {
  const { setEditorDraft, clearPromptDraft } = useDraftStore();
  const prevThreadIdRef = useRef<string | null | undefined>(null);
  const hasSubmittedRef = useRef(false);

  const swapDraft = useStableCallback(() => {
    const prevId = prevThreadIdRef.current;
    prevThreadIdRef.current = effectiveThreadId;
    const editor = editorRef.current;
    const attachments = attachmentsRef.current;
    const saveDraft = (threadId: string) => {
      const editorJSON = editor?.getJSON();
      if (editorJSON) setEditorDraft(threadId, editorJSON, attachments?.getImages() ?? []);
    };
    swapDraftOnThreadChange(
      editor,
      attachments,
      prevId,
      effectiveThreadId,
      saveDraft,
      initialPromptProp,
    );
    stopRecordingRef.current();
  });
  useEffect(() => {
    swapDraft();
  }, [effectiveThreadId, swapDraft]);

  useEffect(() => {
    const editor = editorRef.current;
    const save = () =>
      saveUnsentDraft(editor, { hasSubmittedRef, threadIdRef, attachmentsRef }, setEditorDraft);
    const unregister = registerComposerDraft(save);
    return () => {
      unregister();
      save();
    };
  }, [setEditorDraft, editorRef, attachmentsRef, threadIdRef]);

  useEditorAutoFocus(editorRef, effectiveThreadId, running, loading);

  useEffect(() => {
    if (!initialPromptProp) return;
    // What the user typed over the stored prompt wins, as in the swap above.
    const threadId = threadIdRef.current;
    if (threadId && unsentContent(useDraftStore.getState().drafts[threadId])) return;
    editorRef.current?.setContent(initialPromptProp);
  }, [initialPromptProp, editorRef, threadIdRef]);

  return { hasSubmittedRef, clearPromptDraft };
}

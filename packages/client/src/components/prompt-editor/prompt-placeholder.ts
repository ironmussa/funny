import type { Editor } from '@tiptap/core';
import Placeholder from '@tiptap/extension-placeholder';

declare module '@tiptap/core' {
  interface Storage {
    placeholder: { text: string };
  }
}

/**
 * The empty editor's hint. An extension's options cannot change once its editor
 * is made, so the text is kept in its storage (`setPromptPlaceholder`).
 */
export function promptPlaceholder(text: string) {
  return Placeholder.extend({ addStorage: () => ({ text }) }).configure({
    placeholder: ({ editor }) => editor.storage.placeholder.text,
    // Keep the hint visible while disabled (e.g. the prompt dock shown
    // during thread preparation), not just while editable.
    showOnlyWhenEditable: false,
  });
}

/** Show another hint. It is drawn again only when the selection is set, so set the same one. */
export function setPromptPlaceholder(editor: Editor, text: string) {
  if (editor.storage.placeholder.text === text) return;
  editor.storage.placeholder.text = text;
  const { tr, selection } = editor.state;
  editor.view.dispatch(tr.setSelection(selection));
}

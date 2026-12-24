/**
 * Tiptap makes the editor while rendering and destroys it when the mount comes
 * more than a tick later, then makes an empty one. On a slow page load the
 * composer set a thread's stored prompt on the destroyed editor and showed an
 * empty box.
 */
import { afterEach, expect, test } from 'bun:test';

import { renderHook } from '@testing-library/react';
import Document from '@tiptap/extension-document';
import Paragraph from '@tiptap/extension-paragraph';
import Text from '@tiptap/extension-text';
import { Editor } from '@tiptap/react';
import { createRef } from 'react';

import type { PromptEditorHandle } from '@/components/prompt-editor/types';
import { usePromptEditorHandle } from '@/components/prompt-editor/use-prompt-editor-handle';

const editors: Editor[] = [];

function makeEditor(): Editor {
  const editor = new Editor({ extensions: [Document, Paragraph, Text] });
  editors.push(editor);
  return editor;
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

function renderHandle() {
  const ref = createRef<PromptEditorHandle>();
  const first = makeEditor();
  const view = renderHook(({ editor }) => usePromptEditorHandle(ref, editor), {
    initialProps: { editor: first },
  });
  first.destroy();
  return { ref, replaceWith: (editor: Editor) => view.rerender({ editor }) };
}

test('content set on a destroyed editor goes to the one that replaces it', () => {
  const { ref, replaceWith } = renderHandle();
  ref.current?.setContent('stored prompt');

  const next = makeEditor();
  replaceWith(next);
  expect(next.getText()).toBe('stored prompt');

  // It is given once: a later editor does not get it back.
  const later = makeEditor();
  replaceWith(later);
  expect(later.getText()).toBe('');
});

test('a clear drops the content that was waiting', () => {
  const { ref, replaceWith } = renderHandle();
  ref.current?.setContent('stored prompt');
  ref.current?.clear();

  const next = makeEditor();
  replaceWith(next);
  expect(next.getText()).toBe('');
});

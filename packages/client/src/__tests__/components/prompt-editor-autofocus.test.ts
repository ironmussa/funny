import { afterEach, describe, expect, test, vi } from 'bun:test';

import { canAutofocusEditor, isBehindOpenDialog } from '@/components/prompt-editor/autofocus';
import { MOBILE_QUERY } from '@/hooks/use-mobile';

function mount(html: string) {
  document.body.innerHTML = html;
  return document.querySelector('[data-editor]')!;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('canAutofocusEditor on a touch screen', () => {
  test.each([MOBILE_QUERY, '(hover: none) and (pointer: coarse)'])(
    'the prompt never opens the on-screen keyboard by itself: %s',
    (matching) => {
      const editor = mount('<div contenteditable="true" data-editor></div>');
      expect(canAutofocusEditor(editor, null)).toBe(true);
      const real = window.matchMedia.bind(window);
      const matchMedia = vi
        .spyOn(window, 'matchMedia')
        .mockImplementation((query) => ({ ...real(query), matches: query === matching }));
      try {
        expect(canAutofocusEditor(editor, null)).toBe(false);
      } finally {
        matchMedia.mockRestore();
      }
    },
  );
});

describe('isBehindOpenDialog', () => {
  test('an open dialog the editor is not in covers it (the project filter)', () => {
    const editor = mount(
      '<div contenteditable="true" data-editor></div>' +
        '<div role="dialog" data-state="open"><input /></div>',
    );
    expect(isBehindOpenDialog(editor)).toBe(true);
    // Even with nothing focused, the prompt must not take the caret: the
    // user's next Enter belongs to the dialog.
    expect(canAutofocusEditor(editor, null)).toBe(false);
  });

  test('an editor inside the open dialog may take focus', () => {
    const editor = mount(
      '<div role="dialog" data-state="open"><div contenteditable="true" data-editor></div></div>',
    );
    expect(isBehindOpenDialog(editor)).toBe(false);
  });

  test('a closing dialog and an open popover do not cover it', () => {
    const editor = mount(
      '<div contenteditable="true" data-editor></div>' +
        '<div role="dialog" data-state="closed"></div>' +
        '<div data-radix-popper-content-wrapper><div role="dialog" data-state="open"></div></div>',
    );
    expect(isBehindOpenDialog(editor)).toBe(false);
    expect(canAutofocusEditor(editor, null)).toBe(true);
  });
});

describe('handlePromptKeyDown behind an open dialog', () => {
  test('Enter goes to the dialog, never to submit', async () => {
    const { handlePromptKeyDown } = await import('@/components/prompt-editor/editor-handlers');
    const editor = mount(
      '<div contenteditable="true" data-editor></div>' +
        '<div role="dialog" data-state="open"><input data-search /></div>',
    );
    const search = document.querySelector<HTMLInputElement>('[data-search]')!;
    const seen: string[] = [];
    search.addEventListener('keydown', (e) => seen.push(e.key));
    let submitted = 0;
    const refs = {
      suggestionTypeRef: { current: null },
      onCycleModeRef: { current: undefined },
      onHistoryNavigateRef: { current: undefined },
      onSubmitRef: { current: () => submitted++ },
    };
    const view = { dom: editor, state: { selection: { empty: true, from: 1 } } };
    const event = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true });

    // SAFETY: the handler reads only `dom` and the selection before it returns.
    expect(handlePromptKeyDown(refs, view as never, event)).toBe(true);
    expect(submitted).toBe(0);
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(search);
    expect(seen).toEqual(['Enter']);
  });
});

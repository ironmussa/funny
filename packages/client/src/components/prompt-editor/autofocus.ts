import { opensOnScreenKeyboard } from '@/hooks/use-mobile';

/**
 * Whether a freshly created prompt editor may take focus.
 *
 * Several prompt editors can live on screen at once (the grid's columns, a
 * compose cell, plan / question cards). A column remounts its editor when its
 * thread finishes, and an unconditional autofocus would move the caret out of
 * the field the user is typing in, so their next keystrokes land in the other
 * thread's follow-up. Take focus only when no other text field holds it, and never where
 * it would open an on-screen keyboard.
 */
export function canAutofocusEditor(
  editorDom: Element,
  active: Element | null = typeof document === 'undefined' ? null : document.activeElement,
): boolean {
  if (opensOnScreenKeyboard() || isBehindOpenDialog(editorDom)) return false;
  if (!active || editorDom.contains(active)) return true;
  return !isTextEntry(active);
}

/**
 * Whether an open dialog the editor is not part of covers it (the project
 * filter, a search dialog). Picking in such a dialog can change the open
 * thread, and a prompt that took the caret then would receive the user's next
 * Enter, meant for the dialog, and send. No focus request may take it then,
 * not even an explicit one on thread change.
 */
export function isBehindOpenDialog(
  editorDom: Element,
  doc: Document | null = typeof document === 'undefined' ? null : document,
): boolean {
  return coveringDialog(editorDom, doc) !== null;
}

/** The open dialog that covers the editor, if any (see `isBehindOpenDialog`). */
export function coveringDialog(
  editorDom: Element,
  doc: Document | null = typeof document === 'undefined' ? null : document,
): HTMLElement | null {
  if (!doc) return null;
  const dialogs = doc.querySelectorAll<HTMLElement>(
    '[role="dialog"][data-state="open"], [aria-modal="true"]',
  );
  for (const dialog of dialogs) {
    // Popovers and menus are role="dialog" too, but do not cover the prompt
    // (a model picker hands the caret back to it after a choice).
    if (dialog.closest('[data-radix-popper-content-wrapper]')) continue;
    if (!dialog.contains(editorDom)) return dialog;
  }
  return null;
}

/**
 * Gives the caret back to a dialog that covers the editor: its first text
 * field (the project filter's search), else the dialog itself.
 */
export function returnFocusToDialog(dialog: HTMLElement): void {
  const field = dialog.querySelector<HTMLElement>(
    'input:not([type="hidden"]):not([disabled]), textarea:not([disabled])',
  );
  (field ?? dialog).focus({ preventScroll: true });
}

function isTextEntry(el: Element): boolean {
  if (el.closest('[contenteditable]:not([contenteditable="false"])')) return true;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) {
    return !NON_TEXT_INPUTS.has(el.type);
  }
  return false;
}

const NON_TEXT_INPUTS = new Set([
  'button',
  'checkbox',
  'radio',
  'submit',
  'reset',
  'file',
  'image',
  'range',
  'color',
]);

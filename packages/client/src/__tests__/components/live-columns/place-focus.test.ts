import { afterEach, describe, expect, test } from 'bun:test';

import { editablePrompt, placeFocus } from '@/components/live-columns/place-focus';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(() => {
  document.body.innerHTML = '';
});

describe('placeFocus', () => {
  // Regression: a new column past the edge of the grid refused the focus, asked
  // for once, and the text went to another thread's prompt.
  test('takes the focus from another prompt once the target accepts it', async () => {
    document.body.innerHTML =
      '<textarea id="other"></textarea>' +
      '<div id="cell"><div data-testid="prompt-editor" contenteditable="true" tabindex="0"></div></div>';
    const other = document.querySelector<HTMLElement>('#other')!;
    const cell = document.querySelector<HTMLElement>('#cell')!;
    const prompt = editablePrompt(cell)!;
    const realFocus = prompt.focus.bind(prompt);
    let onScreen = false;
    prompt.focus = () => {
      if (onScreen) realFocus();
    };
    other.focus();

    let done = 0;
    placeFocus(
      () => editablePrompt(cell),
      () => done++,
    );
    await wait(60);
    expect(document.activeElement).toBe(other);
    expect(done).toBe(0);

    onScreen = true;
    await wait(60);
    expect(document.activeElement).toBe(prompt);
    expect(done).toBe(1);
  });

  // Regression: with a busy page the grid had not scrolled to the column yet, and
  // the caret stayed in the prompt the user had before the click on the toast.
  test('shows a column hidden for being off screen before focusing it', async () => {
    document.body.innerHTML =
      '<div data-grid-column data-offscreen><div data-testid="prompt-editor" contenteditable="true" tabindex="0"></div></div>';
    const column = document.querySelector<HTMLElement>('[data-grid-column]')!;
    placeFocus(() => editablePrompt(column));
    await wait(60);
    expect(column.hasAttribute('data-offscreen')).toBe(false);
    expect(document.activeElement).toBe(editablePrompt(column));
  });

  test('stops when the user presses somewhere else', async () => {
    document.body.innerHTML = '<textarea id="late"></textarea>';
    let target: HTMLElement | null = null;
    placeFocus(() => target);
    await wait(40);
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    target = document.querySelector<HTMLElement>('#late');
    await wait(40);
    expect(document.activeElement).not.toBe(target);
  });
});

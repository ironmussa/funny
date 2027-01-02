import { showOffscreenColumn } from './use-grid-offscreen-columns';

/** How long to keep trying to focus a target that is not there or refuses it. */
const FOCUS_WAIT_MS = 2000;

/**
 * The most one frame counts for. Mounting a long conversation can hold the page
 * for a second: that is not time in which the focus was tried and refused.
 */
const MAX_FRAME_MS = 50;

/** The prompt of a grid cell, when it can be written in. */
export function editablePrompt(root: HTMLElement): HTMLElement | null {
  // ProseMirror writes `contenteditable="false"` on an inert prompt.
  return root.querySelector<HTMLElement>('[data-testid="prompt-editor"][contenteditable="true"]');
}

/**
 * Focuses what `findTarget` answers, trying again each frame until it takes the
 * focus, the wait is over or the user presses somewhere else, then calls
 * `onDone`. Returns how to stop trying.
 */
export function placeFocus(
  findTarget: (waitedMs: number) => HTMLElement | null,
  onDone?: () => void,
): () => void {
  let last = performance.now();
  let waited = 0;
  let frame = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    document.removeEventListener('pointerdown', finish, true);
  };
  const finish = () => {
    stop();
    onDone?.();
  };
  const attempt = () => {
    const now = performance.now();
    waited += Math.min(now - last, MAX_FRAME_MS);
    last = now;
    const target = findTarget(waited);
    // Nothing can take the focus in a column hidden for being off screen, and
    // the grid may take a while to scroll to it.
    if (target) showOffscreenColumn(target);
    // The grid scrolls to the column (useGridRevealColumn): a focus that
    // scrolled too would cut its animation short.
    target?.focus({ preventScroll: true });
    const placed = target !== null && target.contains(document.activeElement);
    if (placed || waited >= FOCUS_WAIT_MS) finish();
    else frame = requestAnimationFrame(attempt);
  };
  document.addEventListener('pointerdown', finish, true);
  frame = requestAnimationFrame(attempt);
  return stop;
}

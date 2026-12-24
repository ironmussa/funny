import { type RefObject, useEffect } from 'react';

import { createClientLogger } from '@/lib/client-logger';

import { useGridColumnFocus } from './grid-thread-opener';
import { REVEAL_SCROLLER_ATTR } from './use-grid-offscreen-columns';

const log = createClientLogger('ThreadColumn');

/** How long to wait for the prompt to mount before focusing the message list instead. */
const PROMPT_WAIT_MS = 1000;

/**
 * How long to keep trying to focus a column that refuses it. A column off
 * screen is `content-visibility: hidden`, where nothing can take the focus,
 * until the grid's animated scroll brings it near.
 */
const FOCUS_WAIT_MS = 2000;

/**
 * Where a focus request puts the cursor in a column: its prompt when it is
 * shown and editable, otherwise (once `giveUp`, or at once when the prompt is
 * shown but inert) its message list. Null while neither is there yet.
 */
function columnFocusTarget(root: HTMLElement, giveUp: boolean): HTMLElement | null {
  const editor = root.querySelector<HTMLElement>('[data-testid="prompt-editor"]');
  // ProseMirror writes `contenteditable="false"` on an inert prompt.
  if (editor?.getAttribute('contenteditable') === 'true') return editor;
  if (!editor && !giveUp) return null;
  return root.querySelector<HTMLElement>(`[${REVEAL_SCROLLER_ATTR}]`);
}

/**
 * Opened from the thread list (a click on its row, even when it is already the
 * selected one): put the cursor in this column's prompt, or in its message
 * list when the column shows no editable prompt (a read-only share). The
 * prompt mounts with the conversation, a few frames after the payload loads,
 * so look for it for a short while. Nothing happens while the thread loads.
 * The request is cleared once placed (nonce-guarded, so a newer one survives).
 */
export function useColumnFocusRequest(
  columnRef: RefObject<HTMLDivElement | null>,
  threadId: string,
  loading: boolean,
): void {
  const focusRequest = useGridColumnFocus((s) =>
    s.request?.threadId === threadId ? s.request : null,
  );
  const requestNonce = focusRequest && !loading ? focusRequest.nonce : null;
  useEffect(() => {
    if (requestNonce === null) return;
    log.info({ threadId }, 'grid.focus_column');
    const start = performance.now();
    let frame = 0;
    const focusColumn = () => {
      const root = columnRef.current;
      const waited = performance.now() - start;
      const target = root ? columnFocusTarget(root, waited >= PROMPT_WAIT_MS) : null;
      // The grid scrolls to the column (useGridRevealColumn): a focus that
      // scrolled too would cut its animation short.
      target?.focus({ preventScroll: true });
      const placed = target !== null && target.contains(document.activeElement);
      if (!placed && waited < FOCUS_WAIT_MS) {
        frame = requestAnimationFrame(focusColumn);
        return;
      }
      useGridColumnFocus.getState().consume(requestNonce);
    };
    frame = requestAnimationFrame(focusColumn);
    return () => cancelAnimationFrame(frame);
  }, [columnRef, requestNonce, threadId]);
}

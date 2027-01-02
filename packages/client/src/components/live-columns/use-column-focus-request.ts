import { type RefObject, useEffect } from 'react';

import { createClientLogger } from '@/lib/client-logger';

import { useGridColumnFocus } from './grid-thread-opener';
import { editablePrompt, placeFocus } from './place-focus';
import { REVEAL_SCROLLER_ATTR } from './use-grid-offscreen-columns';

const log = createClientLogger('ThreadColumn');

/** How long to wait for the prompt to mount before focusing the message list instead. */
const PROMPT_WAIT_MS = 1000;

/**
 * Where a focus request puts the cursor in a column: its prompt when it is
 * shown and editable, otherwise (once `giveUp`, or at once when the prompt is
 * shown but inert) its message list. Null while neither is there yet.
 */
function columnFocusTarget(root: HTMLElement, giveUp: boolean): HTMLElement | null {
  const editable = editablePrompt(root);
  if (editable) return editable;
  if (!giveUp && !root.querySelector('[data-testid="prompt-editor"]')) return null;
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
    return placeFocus(
      (waited) => {
        const root = columnRef.current;
        return root ? columnFocusTarget(root, waited >= PROMPT_WAIT_MS) : null;
      },
      () => useGridColumnFocus.getState().consume(requestNonce),
    );
  }, [columnRef, requestNonce, threadId]);
}

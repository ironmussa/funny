import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
} from 'react';
import { useTranslation } from 'react-i18next';

import { EscapeScope } from '@/components/ui/escape-scope';
import { useCenterPanelInset } from '@/hooks/use-center-panel-inset';
import { useCloseBesideBoard } from '@/hooks/use-close-beside-board';

/** Whether Escape in `target` belongs to what the user is typing in. */
function ownsEscape(target: EventTarget): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.closest('input, textarea, select, .xterm') !== null)
  );
}

/** Moves the focus into the popup when it opens, and back to the card when it closes. */
function usePopupFocus() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const popup = ref.current;
    const opener = document.activeElement;
    if (popup && !popup.contains(opener)) popup.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
    };
  }, []);
  return ref;
}

/**
 * The popup of a thread opened from the kanban board or the factory queue
 * (`?left=<view>`), over the dimmed board. It is not the shared `Dialog`,
 * which covers the window: this one covers the board only, so the thread's
 * tools (changes, files, browser) and its terminal stay usable beside it. The
 * close button, a click on the board and Escape (outside a text field) close it.
 */
export function BoardThreadPopup({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const close = useCloseBesideBoard();
  const [regionRef, inset] = useCenterPanelInset();
  const popupRef = usePopupFocus();
  // SAFETY: only CSS custom properties, which CSSProperties does not list.
  const insetVars = {
    '--fw-right': `${inset.right}px`,
    '--fw-bottom': `${inset.bottom}px`,
  } as CSSProperties;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    // A menu or dialog opened from the thread is elsewhere in the page: its Escape is its own.
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    if (ownsEscape(event.target)) return;
    close?.();
  };

  const closeAroundTooltip = (event: Event) => {
    if (event.target && !ownsEscape(event.target)) close?.();
  };

  return (
    <div
      ref={regionRef}
      className="absolute top-0 right-[var(--fw-right)] bottom-[var(--fw-bottom)] left-0 z-30 flex justify-center overflow-hidden p-3 md:p-6"
      style={insetVars}
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label={t('thread.closeBesideBoard', 'Close thread')}
        className="animate-in fade-in-0 absolute inset-0 cursor-default bg-black/60 backdrop-blur-xs duration-100"
        onClick={() => close?.()}
        data-testid="board-thread-popup-backdrop"
      />
      <div
        ref={popupRef}
        role="dialog"
        aria-label={t('thread.boardPopup', 'Thread')}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="animate-in fade-in-0 zoom-in-95 bg-background relative h-full w-full max-w-5xl overflow-clip rounded-lg border shadow-xl outline-hidden duration-100"
        data-testid="board-thread-popup"
      >
        <EscapeScope close={closeAroundTooltip}>{children}</EscapeScope>
      </div>
    </div>
  );
}

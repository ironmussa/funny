import { useEffect, useState, type RefObject } from 'react';

import { useIsMobile } from '@/hooks/use-mobile';

/**
 * Menus and drawers the prompt's selectors open in a portal, outside the prompt box:
 * using them still counts as using the prompt.
 */
const PROMPT_OVERLAYS =
  '[data-radix-popper-content-wrapper], [role="listbox"], [role="menu"], [role="dialog"]';

function isPromptTarget(box: HTMLElement, node: EventTarget | null): boolean {
  if (!(node instanceof Element)) return false;
  return box.contains(node) || node.closest(PROMPT_OVERLAYS) !== null;
}

/**
 * Whether the user is writing in the prompt: on a phone, while the on-screen keyboard is
 * up. It starts when focus enters the prompt box and lasts while focus stays in it or in a
 * menu opened from it; it ends on a tap elsewhere, or when focus leaves for the page
 * (the keyboard closed) without a tap inside the box, whose buttons may not take focus.
 */
function usePromptEngaged(insideRef: RefObject<HTMLElement | null>, enabled: boolean): boolean {
  const [engaged, setEngaged] = useState(false);

  useEffect(() => {
    const box = insideRef.current?.closest<HTMLElement>('[data-prompt-box]');
    if (!enabled || !box) return;
    let pressedInside = false;
    let frame = 0;
    let release: ReturnType<typeof setTimeout> | undefined;

    const onFocusIn = () => setEngaged(true);
    const onPointerDown = (event: PointerEvent) => {
      pressedInside = isPromptTarget(box, event.target);
      if (!pressedInside) setEngaged(false);
    };
    const onPointerEnd = () => {
      // The click that follows still needs the flag; clear it after that.
      clearTimeout(release);
      release = setTimeout(() => {
        pressedInside = false;
      }, 0);
    };
    const onFocusOut = (event: FocusEvent) => {
      if (pressedInside || isPromptTarget(box, event.relatedTarget)) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!pressedInside && !isPromptTarget(box, document.activeElement)) setEngaged(false);
      });
    };

    box.addEventListener('focusin', onFocusIn);
    box.addEventListener('focusout', onFocusOut);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('pointerup', onPointerEnd, true);
    document.addEventListener('pointercancel', onPointerEnd, true);
    // The prompt may already hold focus (the window narrowed while the user wrote).
    const initial = requestAnimationFrame(() => {
      if (box.contains(document.activeElement)) setEngaged(true);
    });
    return () => {
      cancelAnimationFrame(initial);
      cancelAnimationFrame(frame);
      clearTimeout(release);
      box.removeEventListener('focusin', onFocusIn);
      box.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('pointerup', onPointerEnd, true);
      document.removeEventListener('pointercancel', onPointerEnd, true);
    };
  }, [insideRef, enabled]);

  return enabled && engaged;
}

/**
 * Whether an existing thread's prompt is being written in on a phone. Only then does it
 * show the model selector; a new thread and a wider screen always do. `insideRef` is an
 * element inside the prompt box (`[data-prompt-box]`), whose focus is followed.
 */
export function usePromptComposing(
  insideRef: RefObject<HTMLElement | null>,
  isNewThread: boolean,
): boolean {
  const isMobile = useIsMobile();
  return usePromptEngaged(insideRef, isMobile && !isNewThread);
}

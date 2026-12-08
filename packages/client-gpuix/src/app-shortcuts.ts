/**
 * Window-level keyboard shortcuts. The native root sends every key press that
 * no element consumed to `dispatchWindowKeyDown` (see `native-entry.tsx`);
 * components register what they handle with `useWindowShortcut`.
 */

import type { KeyEvent } from '@gpuix/react';
import { useEffect } from 'react';

type ShortcutListener = (event: KeyEvent) => void;

const listeners = new Set<ShortcutListener>();

export function dispatchWindowKeyDown(event: KeyEvent): void {
  for (const listener of listeners) {
    if (event.defaultPrevented) return;
    listener(event);
  }
}

/** Ctrl+<key> on Windows and Linux, Cmd+<key> on macOS, with no other modifier. */
export function isPrimaryShortcut(event: KeyEvent, key: string): boolean {
  const modifiers = event.modifiers;
  if (!modifiers || modifiers.shift || modifiers.alt) return false;
  if (!(modifiers.ctrl || modifiers.cmd)) return false;
  return event.key?.toLowerCase() === key;
}

/** Toggle the navigation sidebar, as Ctrl+B / Cmd+B does in the web client. */
export const isToggleSidebarShortcut = (event: KeyEvent) => isPrimaryShortcut(event, 'b');

/** Calls `handler` for each app-level key press `matches` accepts, while mounted. */
export function useWindowShortcut(matches: (event: KeyEvent) => boolean, handler: () => void) {
  useEffect(() => {
    const listener: ShortcutListener = (event) => {
      if (event.isHeld || !matches(event)) return;
      event.preventDefault();
      handler();
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, [matches, handler]);
}

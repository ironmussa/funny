import {
  createContext,
  type ReactNode,
  type RefObject,
  use,
  useCallback,
  useMemo,
  useRef,
} from 'react';

type CloseOnEscape = (event: Event) => void;

/** Closes the popup whose root is the nearest one. Only its content may use it. */
const EscapeRootContext = createContext<CloseOnEscape | null>(null);
const EscapeScopeContext = createContext<CloseOnEscape | null>(null);

/**
 * What Escape closes besides a tooltip in `children`. Base UI gives Escape to
 * the topmost layer only and a tooltip is one, so without this the first Escape
 * in a dialog closes just the tooltip of the control under the mouse or focus.
 */
export function EscapeScope({ close, children }: { close: CloseOnEscape; children: ReactNode }) {
  return <EscapeScopeContext value={close}>{children}</EscapeScopeContext>;
}

/** The {@link EscapeScope} of a popup's content, closed by its {@link useEscapeRoot}. */
export function EscapeContent({ children }: { children: ReactNode }) {
  const close = use(EscapeRootContext);
  return <EscapeScopeContext value={close}>{children}</EscapeScopeContext>;
}

/** Provides the close of a popup root to its {@link EscapeContent}. */
export function EscapeRoot({ close, children }: { close: CloseOnEscape; children: ReactNode }) {
  return <EscapeRootContext value={close}>{children}</EscapeRootContext>;
}

interface PopupActions {
  close: () => void;
  unmount: () => void;
}

/** The `actionsRef` for a Base UI popup root, and the close for its {@link EscapeRoot}. */
export function useEscapeRoot(): {
  actionsRef: RefObject<PopupActions | null>;
  close: CloseOnEscape;
} {
  const actionsRef = useRef<PopupActions | null>(null);
  const close = useCallback(() => actionsRef.current?.close(), []);
  return useMemo(() => ({ actionsRef, close }), [close]);
}

/** For a tooltip that Escape closed: closes the popup around it too. */
export function useCloseAroundTooltip(): CloseOnEscape {
  const close = use(EscapeScopeContext);
  return useCallback(
    (event) => {
      const { target } = event;
      // An open menu takes the focus, and this Escape is its own.
      if (target instanceof Element && target.closest('[role="menu"], [role="listbox"]')) return;
      close?.(event);
    },
    [close],
  );
}

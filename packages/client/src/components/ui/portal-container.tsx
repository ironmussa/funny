import { createContext, type ReactNode, useContext, useMemo } from 'react';

/**
 * Where the floating parts (tooltips, menus, popovers) of a subtree portal to,
 * read when each one opens. `null` keeps Base UI's default, the main window's
 * `<body>`.
 */
type PortalContainer = { readonly current: HTMLElement | null };

const PortalContainerContext = createContext<PortalContainer | undefined>(undefined);

/** The `<body>` of the window `host` is in now, or `null` in the main window. */
function windowBodyOf(host: HTMLElement): PortalContainer {
  return {
    get current() {
      const doc = host.ownerDocument;
      return doc === document ? null : doc.body;
    },
  };
}

/** The portal container of the nearest {@link PortalContainerScope}, if any. */
export function usePortalContainer(): PortalContainer | undefined {
  return useContext(PortalContainerContext);
}

/**
 * Makes the floating parts of `children` open in the window `host` is in. A
 * dock moved to its own window (dockview popout) keeps its React tree in the
 * main window, so without this its tooltips and menus open in the main
 * window, at the popout's coordinates. The document is read at each open, so
 * a host that moves between windows needs no re-render.
 */
export function PortalContainerScope({
  host,
  children,
}: {
  host: HTMLElement;
  children: ReactNode;
}) {
  const container = useMemo(() => windowBodyOf(host), [host]);
  return <PortalContainerContext value={container}>{children}</PortalContainerContext>;
}

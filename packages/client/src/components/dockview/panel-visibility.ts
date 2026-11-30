import { createContext, useContext } from 'react';

/**
 * Whether the dockview panel around a component is the one shown in its group.
 * `undefined` outside a dock panel. With the right pane split into several
 * groups, more than one review tab is shown at once, so a tab must not decide
 * it is visible by comparing itself with the single stored review sub-tab.
 */
export const DockPanelVisibleContext = createContext<boolean | undefined>(undefined);

/** The panel's own visibility, or `fallback` when not inside a dock panel. */
export function useDockPanelVisible(fallback: boolean): boolean {
  return useContext(DockPanelVisibleContext) ?? fallback;
}

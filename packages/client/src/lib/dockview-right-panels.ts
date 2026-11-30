/** The id of the single right-hand panel, when the right pane is not tabbed. */
export const PANEL_RIGHT = 'right';

/** Whether a dockview panel belongs to the right-hand pane (its tabs, or the single panel). */
export const isRightPanelId = (id: string) => id.startsWith('right:') || id === PANEL_RIGHT;

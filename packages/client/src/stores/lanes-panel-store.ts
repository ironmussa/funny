import { createDockOpenStore } from './dock-open-store';

/**
 * The Factory lanes dock (`FactoryLanesPane`): its own dockview panel with a
 * tab and a close button, beside the center like the Files dock, so it can
 * stay open beside the review panel. Only its open flag lives here, kept
 * across reloads.
 */
export const useLanesPanelStore = createDockOpenStore('tool_docks.lanes.open');

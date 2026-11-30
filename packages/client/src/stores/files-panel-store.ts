import { createDockOpenStore } from './dock-open-store';

/**
 * The Files dock (the project's file tree, `ProjectFilesPane`): its own
 * dockview panel with a tab and a close button, beside the center like the
 * Desktop dock. Only its open flag lives here, kept across reloads.
 */
export const useFilesPanelStore = createDockOpenStore('tool_docks.files.open');

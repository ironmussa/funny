import type { BrowserWindowConstructorOptions } from 'electron';

import { INSTANCE_ID_ARG_PREFIX } from './security.js';

export interface MainWindowOptions {
  instanceId: string;
  preloadPath: string;
  getAllowedOrigin: () => string;
  iconPath?: string;
}

/**
 * Height of the strip at the top of the page where the window controls are
 * drawn (the system title bar and the menu bar are hidden). The page reserves
 * it through the CSS `env(titlebar-area-height)` and drags the window by it.
 */
export const TITLE_BAR_HEIGHT = 32;

export function buildMainWindowOptions(opts: MainWindowOptions): BrowserWindowConstructorOptions {
  const windowOpts: BrowserWindowConstructorOptions = {
    title: 'funny',
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
    // No system title bar or menu bar: the controls are drawn over the
    // page's top strip, in the theme colors the page sends
    // (`window.setTitleBarColors`). Until it does, the dark theme's.
    titleBarStyle: 'hidden',
    titleBarOverlay: { height: TITLE_BAR_HEIGHT, color: '#0a0a0a', symbolColor: '#e5e5e5' },
    webPreferences: {
      preload: opts.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: [`${INSTANCE_ID_ARG_PREFIX}${opts.instanceId}`],
    },
  };
  if (opts.iconPath) {
    windowOpts.icon = opts.iconPath;
  }
  return windowOpts;
}

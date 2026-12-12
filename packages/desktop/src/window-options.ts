import type { BrowserWindowConstructorOptions } from 'electron';

import { INSTANCE_ID_ARG_PREFIX } from './security.js';

export interface MainWindowOptions {
  instanceId: string;
  preloadPath: string;
  getAllowedOrigin: () => string;
  iconPath?: string;
}

export function buildMainWindowOptions(opts: MainWindowOptions): BrowserWindowConstructorOptions {
  const windowOpts: BrowserWindowConstructorOptions = {
    title: 'funny',
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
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

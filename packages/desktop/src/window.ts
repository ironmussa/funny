import { BrowserWindow, shell } from 'electron';

import { isPermissionAllowed, shouldOpenExternally } from './security.js';
import { buildMainWindowOptions, type MainWindowOptions } from './window-options.js';

export function createMainWindow(opts: MainWindowOptions): BrowserWindow {
  const win = new BrowserWindow(buildMainWindowOptions(opts));

  win.once('ready-to-show', () => {
    win.show();
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (shouldOpenExternally(url, opts.getAllowedOrigin())) {
      event.preventDefault();
      void shell.openExternal(url);
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (shouldOpenExternally(url, opts.getAllowedOrigin())) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.session.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      const requestingUrl = webContents.getURL();
      const mediaTypes = 'mediaTypes' in details ? details.mediaTypes : undefined;
      const allowed =
        webContents === win.webContents &&
        isPermissionAllowed(permission, requestingUrl, opts.getAllowedOrigin(), {
          mediaTypes,
        });
      callback(allowed);
    },
  );

  return win;
}

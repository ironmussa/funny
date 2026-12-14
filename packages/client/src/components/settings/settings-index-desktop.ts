/**
 * The desktop app part of the settings index (`settings-index.ts`, openspec
 * `settings-filter`): Preferences › General's server and local runner rows,
 * rendered only inside the desktop app (`DesktopAppSettings`).
 * `scripts/fitness/check-settings-index.ts` reads this file too.
 */
import type { SettingsIndexEntry } from './settings-index';

export const DESKTOP_APP_ENTRIES = [
  {
    id: 'general.desktop-server',
    scope: 'preferences',
    page: 'general',
    kind: 'row',
    title: 'settings.desktopServer',
    description: 'settings.desktopServerDesc',
    keywords: ['electron', 'remote', 'remoto', 'url', 'desktop app', 'app de escritorio'],
  },
  {
    id: 'general.desktop-local-runner',
    scope: 'preferences',
    page: 'general',
    kind: 'row',
    title: 'settings.desktopLocalRunner',
    description: 'settings.desktopLocalRunnerDesc',
    keywords: ['electron', 'runner', 'desktop app', 'app de escritorio'],
  },
] as const satisfies readonly SettingsIndexEntry[];

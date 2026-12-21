import { parseClientRoute, type ParsedClientRoute } from '@funny/client-core';

export {
  parseClientRoute as parseRoute,
  type ParsedClientRoute as ParsedRoute,
} from '@funny/client-core';

/**
 * Whether `pathname` is an old Settings or Preferences URL
 * (`/preferences/:page`, `/settings/:page`, `/projects/:id/settings/:page`).
 * Settings are a dialog now: the route sync opens it and leaves such a URL.
 */
export function isSettingsPath(pathname: string): boolean {
  return isSettingsRoute(parseClientRoute(pathname));
}

/** {@link isSettingsPath} of an already parsed route. */
export function isSettingsRoute(route: ParsedClientRoute): boolean {
  return Boolean(route.preferencesPage || route.settingsPage);
}

import { timingSafeEqual } from 'node:crypto';

import {
  asProfileKey,
  DEFAULT_PROFILE_KEY,
  type ProfileAdapter,
  type ProfileKey,
  type RelayAdapter,
  type RelayTab,
} from './types.js';

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * The path after the relay token, and the profile it names:
 * `/<token>/profile/<key>/…` scopes the request to one funny user's profile,
 * `/<token>/…` to the default one. Null without the token or with a malformed
 * profile key.
 */
export function parseRelayPath(
  rawUrl: string | undefined,
  token: string,
): { rest: string; profileKey: ProfileKey } | null {
  const pathname = (rawUrl ?? '').split('?')[0] ?? '';
  const segments = pathname.split('/');
  if (!constantTimeEquals(segments[1] ?? '', token)) return null;
  let profileKey = DEFAULT_PROFILE_KEY;
  let restSegments = segments.slice(2);
  if (restSegments[0] === 'profile') {
    const named = asProfileKey(restSegments[1] ?? '');
    if (!named) return null;
    profileKey = named;
    restSegments = restSegments.slice(2);
  }
  const rest = `/${restSegments.join('/')}`;
  return { rest: rest.length > 1 ? rest.replace(/\/+$/, '') : rest, profileKey };
}

/**
 * The relay adapter as one profile (one funny user) sees it: only its own tabs
 * and ephemeral contexts, and its own persistent profile for tabs opened
 * without a context. Another profile's tab or context is not found, so a relay
 * connection can neither list, drive, close nor read the cookies of a tab that
 * belongs to another funny user.
 */
export function scopeAdapterToProfile(base: RelayAdapter, profileKey: ProfileKey): ProfileAdapter {
  const setDownloadBehavior = base.setDownloadBehavior?.bind(base);
  const cancelDownload = base.cancelDownload?.bind(base);
  const clearProfile = base.clearProfile?.bind(base);
  const owns = (tab: RelayTab | undefined): tab is RelayTab =>
    tab !== undefined && tab.profileKey === profileKey;
  const ownsContext = (browserContextId: string) =>
    base.listBrowserContextIds(profileKey).includes(browserContextId);

  return {
    getVersion: () => base.getVersion(),
    listTabs: () => base.listTabs().filter(owns),
    getTab: (targetId) => {
      const tab = base.getTab(targetId);
      return owns(tab) ? tab : undefined;
    },
    createTab: (url, browserContextId) => {
      if (browserContextId && !ownsContext(browserContextId)) {
        return Promise.reject(new Error('No browser context with given id found'));
      }
      return base.createTab(url, browserContextId, profileKey);
    },
    closeTab: (targetId) => owns(base.getTab(targetId)) && base.closeTab(targetId),
    activateTab: (targetId) => {
      if (owns(base.getTab(targetId))) base.activateTab(targetId);
    },
    createBrowserContext: () => base.createBrowserContext(profileKey),
    disposeBrowserContext: async (browserContextId) => {
      if (ownsContext(browserContextId)) await base.disposeBrowserContext(browserContextId);
    },
    listBrowserContextIds: () => base.listBrowserContextIds(profileKey),
    getSessionForContext: (browserContextId) => {
      if (browserContextId && !ownsContext(browserContextId)) return undefined;
      return base.getSessionForContext(browserContextId, profileKey);
    },
    setDownloadBehavior: setDownloadBehavior
      ? (behavior, downloadPath) => setDownloadBehavior(behavior, downloadPath, profileKey)
      : undefined,
    cancelDownload: cancelDownload ? (guid) => cancelDownload(guid, profileKey) : undefined,
    clearProfile: clearProfile ? () => clearProfile(profileKey) : undefined,
  };
}

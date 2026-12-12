import type {
  CdpCookie,
  CdpCookieParam,
  ElectronCookieLike,
  ElectronCookieSetDetails,
} from './types.js';

const SAME_SITE_TO_CDP = new Map<string, 'None' | 'Lax' | 'Strict'>([
  ['no_restriction', 'None'],
  ['lax', 'Lax'],
  ['strict', 'Strict'],
]);

const SAME_SITE_FROM_CDP = new Map<string, 'no_restriction' | 'lax' | 'strict'>([
  ['None', 'no_restriction'],
  ['Lax', 'lax'],
  ['Strict', 'strict'],
]);

export function toCdpCookie(c: ElectronCookieLike): CdpCookie {
  const cookie: CdpCookie = {
    name: c.name,
    value: c.value,
    domain: c.domain ?? '',
    path: c.path ?? '/',
    expires: c.expirationDate ?? -1,
    size: c.name.length + c.value.length,
    httpOnly: Boolean(c.httpOnly),
    secure: Boolean(c.secure),
    session: Boolean(c.session),
  };
  const sameSite = c.sameSite ? SAME_SITE_TO_CDP.get(c.sameSite) : undefined;
  if (sameSite) cookie.sameSite = sameSite;
  return cookie;
}

export function fromCdpCookie(c: CdpCookieParam): ElectronCookieSetDetails {
  const scheme = c.secure ? 'https' : 'http';
  const host = (c.domain ?? '').replace(/^\./, '');
  const details: ElectronCookieSetDetails = {
    url: c.url ?? `${scheme}://${host}${c.path ?? '/'}`,
    name: c.name,
    value: c.value,
    secure: c.secure,
    httpOnly: c.httpOnly,
  };
  if (!c.url) {
    details.domain = c.domain;
    details.path = c.path;
  }
  if (c.expires && c.expires > 0) {
    details.expirationDate = c.expires;
  }
  const sameSite = c.sameSite ? SAME_SITE_FROM_CDP.get(c.sameSite) : undefined;
  if (sameSite) details.sameSite = sameSite;
  return details;
}

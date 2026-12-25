/**
 * The URL a sandbox runner uses to reach this server (change thread-sandboxes).
 * Remote sandboxes need a publicly reachable origin: an explicit
 * `FUNNY_PUBLIC_URL`, or the domain Railway injects. Loopback and private
 * addresses are refused — a sandbox on the internet could never reach them.
 */

import { isIPv4 } from 'node:net';

import { err, ok, type Result } from 'neverthrow';

export type PublicServerUrlError = { kind: 'no-public-url'; message: string };

const PRIVATE_NAME = /^(localhost|\[?::1\]?$|.*\.internal$|.*\.local$)/i;
const PRIVATE_IPV4 = /^(127\.|0\.0\.0\.0$|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

/**
 * `hostname` comes from a parsed `URL`, which writes every form of an IPv4
 * address (`10.1`, `0x7f.1`) as four decimal parts. A public name may start
 * like a private address (`10.aa`), so those ranges apply to addresses only.
 */
function isPrivateHost(hostname: string): boolean {
  return PRIVATE_NAME.test(hostname) || (isIPv4(hostname) && PRIVATE_IPV4.test(hostname));
}

export function resolvePublicServerUrl(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Result<string, PublicServerUrlError> {
  const raw =
    env.FUNNY_PUBLIC_URL?.trim() ||
    (env.RAILWAY_PUBLIC_DOMAIN?.trim() ? `https://${env.RAILWAY_PUBLIC_DOMAIN.trim()}` : '');
  const fail = (message: string) =>
    err<string, PublicServerUrlError>({ kind: 'no-public-url', message });
  if (!raw) {
    return fail('Sandboxes need the publicly hosted funny server (set FUNNY_PUBLIC_URL).');
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return fail(`FUNNY_PUBLIC_URL is not a valid URL: ${raw}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return fail('Unsupported URL scheme');
  if (isPrivateHost(url.hostname)) {
    return fail(`${url.hostname} is not reachable from a remote sandbox`);
  }
  return ok(url.origin);
}

/**
 * SSRF protection for outbound HTTP fetches.
 *
 * MCP server URLs are user-controlled (written into `.mcp.json` by anyone with
 * project write access). Without a guard, a malicious config could direct the
 * runner's `fetch()` calls at private RFC1918 ranges, link-local addresses, or
 * cloud metadata endpoints (169.254.169.254) — leaking credentials or letting
 * an attacker pivot inside the runner host's network.
 *
 * `assertSafeOutboundUrl` parses + resolves the target URL, then rejects:
 *   - non-http/https schemes
 *   - URLs containing user-info (credentials in the URL)
 *   - any DNS record that points at a loopback / private / link-local IP
 *
 * Callers MUST `await assertSafeOutboundUrl(url)` BEFORE every user-supplied
 * fetch. The function throws on rejection so it short-circuits the request.
 *
 * Security HI-6 — DNS-rebinding residual risk:
 *   The naive flow does `dns.lookup` then `fetch(url)`. A hostile DNS server
 *   can return a public IP on the first resolution and a private IP on the
 *   second, slipping past the validation between validate-time and
 *   connect-time. Three layers mitigate this here:
 *
 *     1. `assertSafeOutboundUrl` writes the validated answer into a short
 *        in-process cache keyed by hostname (`VALIDATED_CACHE_TTL_MS`).
 *     2. Immediately after validation it calls `Bun.dns.prefetch(hostname)`
 *        so Bun's built-in resolver cache is seeded with the *same*
 *        resolution before `fetch` triggers its own internal lookup.
 *     3. `safeFetch` re-checks the cache on every call and, when a previous
 *        validation is still warm, returns a literal-IP URL for HTTP so the
 *        socket connects to the validated address regardless of any
 *        intervening DNS change. HTTPS keeps the original URL because
 *        rewriting it would break SNI / cert verification; we accept that
 *        residual sliver of risk in exchange for not disabling cert
 *        checking, and document the gap here so a future undici-Dispatcher
 *        refactor (tracked as a follow-up) can close it fully.
 */

import { lookup } from 'dns/promises';
import { isIP } from 'net';

import { addressScope } from '@funny/shared/lib/network-address';

import { log } from './logger.js';

export type OutboundPolicy = {
  /**
   * When true (default), reject any private/loopback/link-local destination.
   * When false, only the always-blocked ranges (cloud metadata + link-local
   * IPv6 + 0.0.0.0) are refused. This is the right policy for outbound
   * fetches whose target is plausibly on the runner's LAN (e.g. a project's
   * configured container launcher running on `192.168.1.50:8080`).
   */
  rejectPrivate?: boolean;
};

/**
 * Per-process cache of validated lookups. Keyed by hostname + policy, with a
 * short TTL so an in-flight `assertSafeOutboundUrl` → `fetch` pair sees a
 * consistent resolution even if the upstream DNS server starts returning a
 * different answer. The TTL is intentionally tiny — we want the result fresh
 * for the immediate fetch, not for unrelated future calls.
 */
const VALIDATED_CACHE_TTL_MS = 2_000;
const validatedCache = new Map<string, { ips: string[]; expiresAt: number }>();

function cacheKey(hostname: string, policy: OutboundPolicy): string {
  return `${policy.rejectPrivate === false ? 'lan' : 'strict'}:${hostname.toLowerCase()}`;
}

function rememberValidated(hostname: string, policy: OutboundPolicy, ips: string[]): void {
  validatedCache.set(cacheKey(hostname, policy), {
    ips,
    expiresAt: Date.now() + VALIDATED_CACHE_TTL_MS,
  });
}

function getValidated(hostname: string, policy: OutboundPolicy): string[] | null {
  const entry = validatedCache.get(cacheKey(hostname, policy));
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    validatedCache.delete(cacheKey(hostname, policy));
    return null;
  }
  return entry.ips;
}

function normalizeHostname(parsed: URL): string {
  const rawHost = parsed.hostname;
  return rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
}

function formatIpForUrlHost(ip: string): string {
  return isIP(ip) === 6 ? `[${ip}]` : ip;
}

interface PinnedDestination {
  url: string;
  init?: RequestInit;
}

function withPinnedHttpDestination(
  rawUrl: string,
  init: RequestInit | undefined,
  policy: OutboundPolicy,
): PinnedDestination {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:') return { url: rawUrl, init };

  const hostname = normalizeHostname(parsed);
  if (isIP(hostname) !== 0) return { url: rawUrl, init };

  const validatedIps = getValidated(hostname, policy);
  const pinnedIp = validatedIps?.[0];
  if (!pinnedIp || isIP(pinnedIp) === 0) return { url: rawUrl, init };

  const pinnedUrl = new URL(rawUrl);
  pinnedUrl.host = `${formatIpForUrlHost(pinnedIp)}${parsed.port ? `:${parsed.port}` : ''}`;

  const headers = new Headers(init?.headers);
  if (!headers.has('host')) headers.set('Host', parsed.host);
  return { url: pinnedUrl.toString(), init: { ...init, headers } };
}

/** Why `address` is refused under `policy`; null when it may be reached. */
function blockedReason(address: string, policy: OutboundPolicy): string | null {
  const scope = addressScope(address);
  if (scope === 'public') return null;
  // Never a legitimate destination, also where the LAN is.
  if (scope === 'metadata') return 'cloud-metadata/link-local';
  if (scope === null) return 'not an address';
  return policy.rejectPrivate === false ? null : 'private/loopback';
}

/** Reject the URL if it points at a non-public destination. */
export async function assertSafeOutboundUrl(
  rawUrl: string,
  policy: OutboundPolicy = {},
): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Refusing non-http(s) URL: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('Refusing URL with embedded credentials');
  }

  // `parsed.hostname` keeps surrounding brackets for IPv6 literals; strip
  // them so `isIP` recognizes the address.
  const rawHost = parsed.hostname;
  if (!rawHost) throw new Error('URL has no hostname');
  const hostname = normalizeHostname(parsed);

  // Literal IP — check directly without DNS.
  if (isIP(hostname) !== 0) {
    const reason = blockedReason(hostname, policy);
    if (reason) {
      log.warn('SSRF blocked: IP literal', { namespace: 'ssrf-guard', hostname, reason });
      throw new Error(`Refusing address ${hostname}: ${reason}`);
    }
    rememberValidated(hostname, policy, [hostname]);
    return;
  }

  // Hostname — resolve and check every record. If DNS returns 0 records,
  // `fetch` will fail anyway, so the lookup failure is allowed to bubble.
  const records = await lookup(hostname, { all: true });
  for (const r of records) {
    const reason = blockedReason(r.address, policy);
    if (reason) {
      log.warn('SSRF blocked: hostname resolves to forbidden range', {
        namespace: 'ssrf-guard',
        hostname,
        address: r.address,
        reason,
      });
      throw new Error(`Refusing host ${hostname}: resolves to ${reason}`);
    }
  }
  rememberValidated(
    hostname,
    policy,
    records.map((r) => r.address),
  );

  // Seed Bun's internal resolver cache with the same hostname so the
  // resolution Bun's `fetch` performs internally is most likely to hit our
  // freshly-validated record set rather than a re-query. Best-effort: if
  // the API is unavailable (different Bun version), silently skip.
  try {
    type BunDnsLike = { prefetch?: (h: string) => void } | undefined;
    const bunDns: BunDnsLike = globalThis.Bun?.dns;
    const prefetch = bunDns?.prefetch;
    if (isPrefetch(prefetch)) prefetch.call(bunDns, hostname);
  } catch {
    // ignore — caching is a defense-in-depth measure, not a hard requirement
  }
}

const MAX_REDIRECTS = 5;

/** The address a redirect answer names; null for any other answer. */
function redirectTarget(response: Response, from: string): string | null {
  if (![301, 302, 303, 307, 308].includes(response.status)) return null;
  const location = response.headers.get('location');
  return location ? new URL(location, from).toString() : null;
}

/** Credentials meant for one origin do not follow a redirect to another. */
function withoutCredentials(init: RequestInit | undefined): RequestInit {
  const headers = new Headers(init?.headers);
  for (const name of ['authorization', 'cookie', 'proxy-authorization']) headers.delete(name);
  return { ...init, headers };
}

/**
 * Validate, connect, and validate again before following each redirect: the
 * server that answers chooses the next address. Only a request without a body
 * is redirected; the others carry codes and secrets for the address they name.
 */
async function guardedFetch(
  url: string,
  init: RequestInit | undefined,
  policy: OutboundPolicy,
): Promise<Response> {
  let target = url;
  let request = init;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertSafeOutboundUrl(target, policy);
    const pinned = withPinnedHttpDestination(target, request, policy);
    const response = await fetch(pinned.url, { ...pinned.init, redirect: 'manual' });
    const next = init?.redirect === 'manual' ? null : redirectTarget(response, target);
    if (next === null) return response;
    await response.body?.cancel();
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      throw new Error(`Refusing to redirect a ${method} request to ${new URL(next).origin}`);
    }
    if (new URL(next).origin !== new URL(target).origin) request = withoutCredentials(request);
    target = next;
  }
  throw new Error(`Refusing more than ${MAX_REDIRECTS} redirects from ${new URL(url).origin}`);
}

/** Convenience wrapper: validate then fetch. Use for URLs that should ONLY
 * reach public destinations (LLM provider endpoints, MCP discovery, etc.). */
export async function safeFetch(url: string, init?: RequestInit): Promise<Response> {
  return guardedFetch(url, init, {});
}

/**
 * Variant of {@link safeFetch} for URLs the operator opts into reaching
 * the LAN — typically a container launcher (`launcherUrl`) or the
 * `containerUrl` returned by one. Cloud-metadata + 0.0.0.0 + IPv6
 * link-local remain blocked because those aren't legitimate destinations
 * for any of these flows, but RFC1918 / loopback are allowed.
 *
 * Operators who want strict-mode for these too can set the env var:
 *   `FUNNY_STRICT_OUTBOUND_PRIVATE=1`
 */
export async function safeFetchUserUrl(url: string, init?: RequestInit): Promise<Response> {
  const strict = process.env.FUNNY_STRICT_OUTBOUND_PRIVATE === '1';
  return guardedFetch(url, init, { rejectPrivate: strict });
}

/** Bun's `dns.prefetch`, when this Bun version has one. */
function isPrefetch(value: unknown): value is (hostname: string) => void {
  return typeof value === 'function';
}

/**
 * The server's GitHub App calls, counted: each request records
 * `github.app_request` (method, route with ids folded, status, user agent), and
 * each answer that carries the rate-limit headers records
 * `github.rate_limit_remaining` (gauge, attr `resource`). An installation has
 * 5,000 REST calls an hour; when they run out, every call answers 403 and the
 * factory cannot read its repository. These say which route spends them.
 */
import { metric } from './telemetry.js';

/** `/repos/o/r/pulls/12/files?page=2` → `/repos/:repo/pulls/:n/files`. */
export function githubRouteOf(url: string): string {
  const path = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0] ?? '';
  return path
    .replace(/^\/repos\/[^/]+\/[^/]+/, '/repos/:repo')
    .replace(/^\/installations\/\d+/, '/installations/:id')
    .split('/')
    .map((part) => {
      if (/^\d+$/.test(part)) return ':n';
      if (/^[0-9a-f]{40}$/i.test(part)) return ':sha';
      return part;
    })
    .join('/')
    .replace(/\/(contents|git\/(trees|ref|refs))\/.+$/, '/$1/:path')
    .replace(/\/compare\/.+$/, '/compare/:range')
    .replace(/\/branches\/.+$/, '/branches/:branch');
}

/** `fetch`, with every call to GitHub counted. */
export function instrumentGithubFetch(inner: typeof fetch = fetch): typeof fetch {
  const counted = async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    // Read the URL, method and agent from one Request, whatever form `input` takes.
    const request = new Request(input, init);
    const attributes = {
      method: request.method,
      route: githubRouteOf(request.url),
      agent: request.headers.get('user-agent') ?? undefined,
    };
    let response: Response;
    try {
      response = await inner(input, init);
    } catch (error) {
      metric('github.app_request', 1, {
        unit: '1',
        attributes: { ...attributes, status: 'network-error' },
      });
      throw error;
    }
    metric('github.app_request', 1, {
      unit: '1',
      attributes: { ...attributes, status: response.status },
    });
    const remaining = Number(response.headers.get('x-ratelimit-remaining'));
    if (response.headers.has('x-ratelimit-remaining') && Number.isFinite(remaining)) {
      metric('github.rate_limit_remaining', remaining, {
        type: 'gauge',
        unit: '1',
        attributes: { resource: response.headers.get('x-ratelimit-resource') ?? 'core' },
      });
    }
    return response;
  };
  // SAFETY: `counted` has fetch's call signature, and `preconnect` is the inner fetch's own.
  return Object.assign(counted, { preconnect: inner.preconnect }) as typeof fetch;
}

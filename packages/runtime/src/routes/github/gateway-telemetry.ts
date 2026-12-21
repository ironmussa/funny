/**
 * The runner's telemetry of its GitHub traffic: one listener on the process's
 * GitHub gateway, so every call (the GitHub routes, the sandbox token writer)
 * is counted in one place with how it was answered.
 *
 * - `github.api.calls` by `route`, `method`, `outcome` and `status`: how many
 *   reads reach GitHub (`network`), cost nothing (`fresh`, `negative`,
 *   `shared`) or cost no rate limit (`revalidated`).
 * - `github.api.duration_ms` for the calls that reached GitHub.
 * - `github.api.rate_limit_remaining`, the credential's remaining calls.
 */
import { githubGateway, type GithubCallEvent } from '@funny/core/github-api';

import { log } from '../../lib/logger.js';
import { metric, recordHistogram } from '../../lib/telemetry.js';

/** Outcomes of a call that went to GitHub. */
const REACHED_GITHUB = new Set<GithubCallEvent['outcome']>(['network', 'revalidated', 'limited']);

function report(event: GithubCallEvent): void {
  const attributes = {
    route: event.route,
    method: event.method,
    outcome: event.outcome,
    status: event.status ?? 0,
  };
  metric('github.api.calls', 1, { unit: '{call}', attributes });
  if (REACHED_GITHUB.has(event.outcome) || event.outcome === 'error') {
    recordHistogram('github.api.duration_ms', event.durationMs, { unit: 'ms', attributes });
  }
  if (event.rateLimitRemaining !== null) {
    metric('github.api.rate_limit_remaining', event.rateLimitRemaining, {
      unit: '{call}',
      type: 'gauge',
      attributes: { route: event.route },
    });
  }
  if (event.outcome === 'limited') {
    log.warn('github rate limit: backing off', {
      namespace: 'github-api',
      route: event.route,
      status: event.status,
      cooldownMs: event.cooldownMs,
    });
  } else if (event.outcome === 'error' || (event.status ?? 0) >= 500) {
    log.warn('github call failed', {
      namespace: 'github-api',
      route: event.route,
      method: event.method,
      status: event.status,
    });
  }
}

githubGateway.subscribe(report);

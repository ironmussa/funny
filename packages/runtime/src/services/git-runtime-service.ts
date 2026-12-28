/**
 * Runtime-level Git orchestration. Low-level Git execution stays in
 * `@funny/core/git`; this service owns route-facing policy such as fetch
 * throttling and in-flight dedupe.
 */

import { existsSync } from 'fs';

import { fetchRemote, gitRead, invalidateCheckout, type GitIdentityOptions } from '@funny/core/git';
import type { DomainError } from '@funny/shared/errors';
import { ok, type Result } from 'neverthrow';

import { log } from '../lib/logger.js';
import { startSpan } from '../lib/telemetry.js';

const FETCH_THROTTLE_MS = 3 * 60_000;

const lastFetchTs = new Map<string, number>();
const fetchInFlightByPath = new Set<string>();

interface BackgroundFetchOptions {
  projectId: string;
  projectPath: string;
  identity?: GitIdentityOptions;
  attrs?: Record<string, string | number | boolean>;
  onFetched?: () => void | Promise<void>;
}

interface ExplicitFetchOptions {
  cwd: string;
  identity?: GitIdentityOptions;
}

/** Snapshot of remote-tracking refs (`<sha> <ref>` lines), or null when unreadable. */
async function readRemoteRefs(cwd: string): Promise<string | null> {
  try {
    const result = await gitRead(
      ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/remotes'],
      {
        cwd,
        reject: false,
      },
    );
    return result.exitCode === 0 ? result.stdout : null;
  } catch {
    return null;
  }
}

class GitRuntimeService {
  scheduleBackgroundFetch(opts: BackgroundFetchOptions): boolean {
    const { projectId, projectPath, identity, attrs, onFetched } = opts;
    const lastFetch = lastFetchTs.get(projectId) ?? 0;
    if (Date.now() - lastFetch <= FETCH_THROTTLE_MS) return false;
    if (fetchInFlightByPath.has(projectPath)) return false;
    lastFetchTs.set(projectId, Date.now());
    // A project whose folder was deleted or moved cannot be fetched; the
    // throttle above still applies, so it is checked once per window.
    if (!existsSync(projectPath)) return false;
    fetchInFlightByPath.add(projectPath);

    const span = startSpan('git.fetch_remote', {
      attributes: { projectId, background: true, ...(attrs ?? {}) },
    });
    void (async () => {
      const refsBefore = await readRemoteRefs(projectPath);
      const result = await fetchRemote(projectPath, identity);
      if (result.isErr()) {
        span.end('error', result.error.message);
        fetchInFlightByPath.delete(projectPath);
        log.warn('Background git fetch failed', {
          namespace: 'git-service',
          projectId,
          error: result.error.message,
        });
        return;
      }
      span.end('ok');
      const refsAfter = await readRemoteRefs(projectPath);
      fetchInFlightByPath.delete(projectPath);
      // Most background fetches bring nothing new. Keep what was read and
      // skip the client refetch wave unless a remote-tracking ref moved (an
      // unreadable snapshot counts as "moved").
      if (refsBefore !== null && refsBefore === refsAfter) return;
      invalidateCheckout(projectPath);
      try {
        await onFetched?.();
      } catch (err) {
        log.warn('Background fetch onFetched callback failed', {
          namespace: 'git-service',
          projectId,
          error: String(err),
        });
      }
    })();
    return true;
  }

  /** Fetch now, on the user's request. */
  async fetchNow(opts: ExplicitFetchOptions): Promise<Result<boolean, DomainError>> {
    const result = await fetchRemote(opts.cwd, opts.identity);
    if (result.isErr()) return result;
    invalidateCheckout(opts.cwd);
    return ok(result.value);
  }

  clearFetchStateForTests(): void {
    lastFetchTs.clear();
    fetchInFlightByPath.clear();
  }
}

export const gitRuntimeService = new GitRuntimeService();

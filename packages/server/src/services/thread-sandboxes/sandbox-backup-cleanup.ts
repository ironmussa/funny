/**
 * @domain subdomain: Thread Sandboxes
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * Deletes the GitHub copies of deleted sandbox threads
 * (`refs/funny/backup/<threadId>`, written by the runner's `sandbox-backup`)
 * 30 days after the thread was deleted.
 *
 * What to delete comes only from this server's own record of the deletion (the
 * `sandbox.destroy` activity, which names the repository), never from a listing
 * of the repository's copies: another funny server may own the others. A copy
 * is asked for on every daily pass during its last week, so a failed delete is
 * tried again; one that is already gone counts as deleted.
 */

import { createGithubRest } from '@funny/core/github-app';
import { parseStoredJson } from '@funny/shared/json-validation';
import { and, eq, gte, lt } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '../../db/index.js';
import { activities } from '../../db/schema.js';
import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import { accessCapToken } from '../github-app/access-cap-token.js';
import { loadGithubAppConfig, sqlSettingsStore } from '../github-app/app-config.js';
import { createGithubAppTokenIssuer } from '../github-app/token-issuer.js';
import { userConnections } from '../github-app/user-connection.js';

const DAY_MS = 24 * 60 * 60_000;
const KEEP_MS = 30 * DAY_MS;
/** How long past its term a copy is still asked for. */
const RETRY_MS = 7 * DAY_MS;

export interface DeletedThreadCopy {
  threadId: string;
  /** The deleted thread's owner, whose GitHub access caps the delete. */
  userId: string;
  /** `owner/name`. */
  repo: string;
}

export interface SandboxBackupCleanupDeps {
  /** Copies of the threads deleted between the two ISO times. */
  deletedBetween(from: string, to: string): Promise<DeletedThreadCopy[]>;
  /** Delete one copy; the reason when it could not be done. */
  deleteCopy(copy: DeletedThreadCopy): Promise<string | null>;
  now?: () => number;
}

export function createSandboxBackupCleanup(deps: SandboxBackupCleanupDeps) {
  const now = deps.now ?? Date.now;
  let nextAt = 0;
  return {
    /** Runs at most once a day, however often it is called. */
    async pass(): Promise<void> {
      if (now() < nextAt) return;
      nextAt = now() + DAY_MS;
      const due = await deps.deletedBetween(
        new Date(now() - KEEP_MS - RETRY_MS).toISOString(),
        new Date(now() - KEEP_MS).toISOString(),
      );
      for (const copy of due) {
        const refused = await deps.deleteCopy(copy);
        metric('thread_sandboxes.backup_cleanup', 1, {
          unit: '1',
          attributes: { outcome: refused ? 'failed' : 'deleted' },
        });
        if (!refused) continue;
        log.warn('Could not delete the GitHub copy of a deleted thread', {
          namespace: 'thread-sandboxes',
          threadId: copy.threadId,
          repo: copy.repo,
          error: refused,
        });
      }
    },
  };
}

/** The `sandbox.destroy` input this reads (`@funny/shared/activities`). */
const destroyInputSchema = z.object({ reason: z.string(), repo: z.string().optional() });

/** The deletions this server recorded, with the repository each copy is in. */
export async function deletedSandboxThreads(
  from: string,
  to: string,
): Promise<DeletedThreadCopy[]> {
  const rows = await db
    .select({
      threadId: activities.threadId,
      userId: activities.userId,
      input: activities.input,
    })
    .from(activities)
    .where(
      and(
        eq(activities.kind, 'sandbox.destroy'),
        gte(activities.startedAt, from),
        lt(activities.startedAt, to),
      ),
    );
  return rows.flatMap(({ threadId, userId, input }) => {
    const parsed = parseStoredJson(destroyInputSchema, input, 'sandbox.destroy input');
    if (!parsed.ok || !threadId || parsed.value.reason !== 'thread-deleted') return [];
    return parsed.value.repo ? [{ threadId, userId, repo: parsed.value.repo }] : [];
  });
}

/** Deletes a copy with the App's token for its repository, capped by the owner's access. */
export function createGithubCopyDeleter(
  deps: {
    fetch?: typeof fetch;
    token?: (userId: string, repo: string) => Promise<{ token: string } | { refused: string }>;
  } = {},
) {
  const issuer = createGithubAppTokenIssuer({
    app: () => loadGithubAppConfig(process.env, sqlSettingsStore),
    connectionRefused: (token) => userConnections.tokenRefused(token),
  });
  const tokenFor =
    deps.token ??
    (async (userId: string, repo: string) => {
      const issued = await issuer.issue(repo, await accessCapToken(userId, null));
      return issued.isOk() ? { token: issued.value.token } : { refused: issued.error.message };
    });
  const github = createGithubRest({ fetch: deps.fetch, userAgent: 'funny-sandbox-backups' });

  return async ({ threadId, userId, repo }: DeletedThreadCopy): Promise<string | null> => {
    const access = await tokenFor(userId, repo);
    if ('refused' in access) return access.refused;
    const path = `/repos/${repo}/git/refs/funny/backup/${encodeURIComponent(threadId)}`;
    const res = await github(path, { method: 'DELETE', auth: `Bearer ${access.token}` });
    if (res.isErr()) return res.error.message;
    // 422 "Reference does not exist": deleted before, or never copied.
    return res.value.ok || res.value.status === 422 ? null : `GitHub answered ${res.value.status}`;
  };
}

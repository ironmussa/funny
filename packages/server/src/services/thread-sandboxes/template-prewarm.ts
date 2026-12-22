/**
 * Builds the runner template before a thread needs it. Without it the first
 * sandbox thread after a deploy, or on a new connection, installs the whole
 * runner itself (minutes) instead of starting from a template (seconds).
 *
 * Each pass takes the connections some project runs its sandboxes on and
 * starts the missing builds; it never waits for one. A ready template is not
 * asked about again in this process, and a failed build waits before the next.
 */

import type { RunnerTemplateManager } from '@funny/sandbox';
import { ne } from 'drizzle-orm';

import { db } from '../../db/index.js';
import { projectSandboxSettings } from '../../db/schema.js';
import { log } from '../../lib/logger.js';
import type { InfraConnectionService } from './infra-connections.js';

const RETRY_AFTER_FAILURE_MS = 30 * 60_000;

interface SandboxConnectionRef {
  userId: string;
  connectionId: string;
}

/** The connections at least one project has chosen for its sandboxes. */
async function connectionsInUse(): Promise<SandboxConnectionRef[]> {
  return db
    .selectDistinct({
      userId: projectSandboxSettings.userId,
      connectionId: projectSandboxSettings.connectionId,
    })
    .from(projectSandboxSettings)
    .where(ne(projectSandboxSettings.connectionId, ''));
}

export function createTemplatePrewarmer(deps: {
  connections: Pick<InfraConnectionService, 'providerFor'>;
  /** This server build's templates; null when sandboxes cannot install it (commit not pushed). */
  templates: () => Promise<Pick<RunnerTemplateManager, 'ensure'> | null>;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  /** Connection → when to look at it again; `Infinity` once its template is ready or building. */
  const nextCheck = new Map<string, number>();

  const prepare = async (
    templates: Pick<RunnerTemplateManager, 'ensure'>,
    { userId, connectionId }: SandboxConnectionRef,
  ) => {
    const result = await deps.connections
      .providerFor(userId, connectionId)
      .mapErr((error) => error.message)
      .andThen(({ provider }) =>
        templates.ensure(connectionId, provider).mapErr((error) => error.message),
      );
    if (result.isOk()) return;
    nextCheck.set(connectionId, now() + RETRY_AFTER_FAILURE_MS);
    log.warn('Runner template could not be prepared', {
      namespace: 'thread-sandboxes',
      connectionId,
      error: result.error,
    });
  };

  return {
    /** Start the missing builds. Resolves with them, for tests: callers do not wait. */
    async pass(): Promise<{ builds: Promise<unknown> }> {
      const due = (await connectionsInUse()).filter(
        ({ connectionId }) => (nextCheck.get(connectionId) ?? 0) <= now(),
      );
      const templates = due.length > 0 ? await deps.templates() : null;
      if (!templates) return { builds: Promise.resolve() };
      for (const { connectionId } of due) nextCheck.set(connectionId, Infinity);
      return { builds: Promise.all(due.map((ref) => prepare(templates, ref))) };
    },
  };
}

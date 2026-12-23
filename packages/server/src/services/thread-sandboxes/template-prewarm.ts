/**
 * Builds the runner template before a thread needs it. Without it the first
 * sandbox thread after a deploy, or on a new connection, installs the whole
 * runner itself (minutes) instead of starting from a template (seconds).
 *
 * Each pass takes the connections some project runs its sandboxes on, with the
 * variants (openspec sandbox-variants) used there, and starts the missing builds; it never waits for one. A ready template is not
 * asked about again in this process, and a failed build waits before the next.
 */

import type { RunnerTemplateManager } from '@funny/sandbox';
import { sandboxVariantOf, type SandboxVariant } from '@funny/shared/sandbox-variant';
import { ne } from 'drizzle-orm';

import { db } from '../../db/index.js';
import { projectSandboxSettings } from '../../db/schema.js';
import { log } from '../../lib/logger.js';
import type { InfraConnectionService } from './infra-connections.js';

const RETRY_AFTER_FAILURE_MS = 30 * 60_000;

interface TemplateUse {
  userId: string;
  connectionId: string;
  variant: SandboxVariant;
}

const keyOf = ({ connectionId, variant }: TemplateUse) => `${connectionId}:${variant}`;

/** The connections and variants at least one project has chosen for its sandboxes. */
async function templatesInUse(): Promise<TemplateUse[]> {
  const rows = await db
    .selectDistinct({
      userId: projectSandboxSettings.userId,
      connectionId: projectSandboxSettings.connectionId,
      variant: projectSandboxSettings.variant,
    })
    .from(projectSandboxSettings)
    .where(ne(projectSandboxSettings.connectionId, ''));
  return rows.map((row) => ({ ...row, variant: sandboxVariantOf(row.variant) }));
}

export function createTemplatePrewarmer(deps: {
  connections: Pick<InfraConnectionService, 'providerFor'>;
  /** This server build's templates; null when sandboxes cannot install it (commit not pushed). */
  templates: () => Promise<Pick<RunnerTemplateManager, 'ensure'> | null>;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  /** Connection and variant → when to look at it again; `Infinity` once its template is ready or building. */
  const nextCheck = new Map<string, number>();

  const prepare = async (templates: Pick<RunnerTemplateManager, 'ensure'>, use: TemplateUse) => {
    const { userId, connectionId, variant } = use;
    const result = await deps.connections
      .providerFor(userId, connectionId)
      .mapErr((error) => error.message)
      .andThen(({ provider }) =>
        templates.ensure(connectionId, provider, variant).mapErr((error) => error.message),
      );
    if (result.isOk()) return;
    nextCheck.set(keyOf(use), now() + RETRY_AFTER_FAILURE_MS);
    log.warn('Runner template could not be prepared', {
      namespace: 'thread-sandboxes',
      connectionId,
      variant,
      error: result.error,
    });
  };

  /** One build at a time per connection: a small plan allows a single machine. */
  const prepareInTurn = async (
    templates: Pick<RunnerTemplateManager, 'ensure'>,
    uses: TemplateUse[],
  ) => {
    for (const use of uses) await prepare(templates, use);
  };

  return {
    /** Start the missing builds. Resolves with them, for tests: callers do not wait. */
    async pass(): Promise<{ builds: Promise<unknown> }> {
      const due = (await templatesInUse()).filter(
        (use) => (nextCheck.get(keyOf(use)) ?? 0) <= now(),
      );
      const templates = due.length > 0 ? await deps.templates() : null;
      if (!templates) return { builds: Promise.resolve() };
      for (const use of due) nextCheck.set(keyOf(use), Infinity);
      const connectionIds = [...new Set(due.map((use) => use.connectionId))];
      return {
        builds: Promise.all(
          connectionIds.map((id) =>
            prepareInTurn(
              templates,
              due.filter((use) => use.connectionId === id),
            ),
          ),
        ),
      };
    },
  };
}

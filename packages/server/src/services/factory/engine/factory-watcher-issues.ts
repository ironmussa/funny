/**
 * What a watcher tick does about the issues its runs wait on: the ones an
 * author answered, and the ones whose work went to other issues.
 *
 * @domain subdomain: Issue Factory
 * @domain type: app-service
 * @domain layer: application
 */

import { log } from '../../../lib/logger.js';
import { serverActivities } from '../../activities/server-activities.js';
import type { FactoryRepoReader } from '../host/index.js';
import { issueChangedSince } from '../roles/index.js';
import type { WatchedFactory } from '../settings/index.js';
import { closeFinishedParents } from './factory-parent-close.js';
import { readIssuesNow } from './factory-watcher-reads.js';
import type { FactoryWatcherContext } from './factory-watcher-state.js';

/**
 * Runs parked on their issue (`needs_info`) whose issue changed since triage
 * asked, or was closed: back in the queue, where admission triages an open one
 * again when a slot is free and drops a closed one. The issues are read
 * together; one that cannot be read now is looked at again next tick.
 */
export async function retriageAnswered(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  reader: FactoryRepoReader,
): Promise<void> {
  const waiting = await w.runs.needingInfo(factory.id);
  if (waiting.isErr()) return;
  const issues = await readIssuesNow(
    w.deps.github,
    reader,
    waiting.value.flatMap((run) => run.issueNumber ?? []),
    'runs waiting for information',
  );
  for (const run of waiting.value) {
    const issue = run.issueNumber === null ? undefined : issues.get(run.issueNumber);
    if (!issue) continue;
    const answered = issue.state === 'closed' || issueChangedSince(run.triage, issue.updatedAt);
    if (!answered) continue;
    const moved = await w.runs.retriage(run);
    if (moved.isOk() && moved.value) {
      log.info('Issue factory triages an issue again: it changed', {
        namespace: 'factory',
        factoryId: factory.id,
        runId: run.id,
        issue: run.issueNumber,
      });
    }
  }
}

/**
 * Close the issues whose work went to other issues once those are all closed
 * (`factory-parent-close.ts`), so the issues they block can start.
 */
export async function closeParentsOf(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  reader: FactoryRepoReader,
): Promise<void> {
  const all = await w.runs.list(factory.id);
  if (all.isErr()) return;
  await closeFinishedParents(
    {
      github: w.deps.github,
      activities: w.deps.activities ?? serverActivities,
      recordTriage: async (runId, triage) => {
        const saved = await w.runs.update(runId, { triage });
        if (saved.isErr()) {
          log.warn('Issue factory could not mark a closed parent issue', {
            namespace: 'factory',
            runId,
            error: saved.error.message,
          });
        }
      },
    },
    reader,
    all.value,
  );
}

/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * Small read-only queries over `factory_settings` and `factory_runs` used by
 * the settings service and lanes.
 */

import { errorMessage } from '@funny/shared/errors';
import { and, eq } from 'drizzle-orm';
import { ResultAsync } from 'neverthrow';

import { db } from '../../../db/index.js';
import { factoryRuns, factorySettings } from '../../../db/schema.js';
import type { FactoryLaneView } from '../lanes/index.js';
import { TERMINAL_STATES } from '../runs/index.js';
import type { FactorySettingsError } from './factory-settings.js';

export interface LaneRunCounts {
  open: number;
  merged: number;
  /** When the latest of the lane's runs merged into it (ISO), or null. */
  lastMergedAt: string | null;
}

const TERMINAL = new Set<string>(TERMINAL_STATES);

const storageError = (cause: unknown): FactorySettingsError => ({
  kind: 'storage',
  message: errorMessage(cause),
});

const byOwner = (userId: string, projectId: string) =>
  and(eq(factorySettings.projectId, projectId), eq(factorySettings.userId, userId));

/** The lane's runs counted by where they stand, in one read. */
export const laneRunCounts = (
  lane: FactoryLaneView,
): ResultAsync<LaneRunCounts, FactorySettingsError> =>
  ResultAsync.fromPromise(
    db
      .select({ state: factoryRuns.state, completedAt: factoryRuns.completedAt })
      .from(factoryRuns)
      .where(and(eq(factoryRuns.factoryId, lane.factoryId), eq(factoryRuns.lane, lane.name))),
    storageError,
  ).map((rows) => {
    const merged = rows.filter((row) => row.state === 'merged');
    const times = merged.flatMap((row) => (row.completedAt ? [row.completedAt] : []));
    return {
      open: rows.filter((row) => !TERMINAL.has(row.state)).length,
      merged: merged.length,
      lastMergedAt: times.length > 0 ? times.reduce((a, b) => (a > b ? a : b)) : null,
    };
  });

/**
 * The branch a factory merges into, as its enabler configured it, or null for
 * the repository's default branch (or no factory).
 */
export async function factoryBaseBranchOf(
  userId: string,
  projectId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ baseBranch: factorySettings.baseBranch })
    .from(factorySettings)
    .where(byOwner(userId, projectId));
  return row?.baseBranch || null;
}

/**
 * The branch "Finish lane" merges a lane into ("Finish into"), or null for the
 * factory's "merge into" branch.
 */
export async function factoryLaneFinishBranchOf(
  userId: string,
  projectId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ laneFinishBranch: factorySettings.laneFinishBranch })
    .from(factorySettings)
    .where(byOwner(userId, projectId));
  return row?.laneFinishBranch || null;
}

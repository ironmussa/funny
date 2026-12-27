import type { Activity } from '@funny/shared';
import { ACTIVITY_KINDS } from '@funny/shared/activities';

/**
 * Which activities can be redone from their row, and how. Retry never starts
 * the operation: a clone opens its form filled from the recorded input. Only
 * an operation with such a form has a retry; what a row merely opens (its
 * thread, its pull request…) is its click, in `activity-target.ts`.
 */

export interface CloneFormValues {
  cloneUrl: string;
  destinationPath: string;
  name?: string;
}

/** The clone form's values for redoing this activity, or null when it has no retry. */
export function cloneToRetry(activity: Activity): CloneFormValues | null {
  if (activity.kind !== 'project.clone') return null;
  if (activity.status !== 'failed' && activity.status !== 'interrupted') return null;
  const parsed = ACTIVITY_KINDS['project.clone'].input.safeParse(activity.input);
  return parsed.success ? parsed.data : null;
}

/** How long a runner keeps undo snapshots (`git-undo.ts`, 30 days). */
const SNAPSHOT_RETENTION_MS = 30 * 24 * 60 * 60_000;

/**
 * Whether the panel offers Restore: a finished activity that saved an undo
 * snapshot young enough to still be on the runner. The runner has the last
 * word (`404 snapshot-gone`).
 */
export function canRestoreActivity(activity: Activity, now = Date.now()): boolean {
  if (activity.status !== 'succeeded' || !activity.resultRef?.snapshot) return false;
  const ended = Date.parse(activity.endedAt ?? activity.startedAt);
  return Number.isFinite(ended) && now - ended < SNAPSHOT_RETENTION_MS;
}

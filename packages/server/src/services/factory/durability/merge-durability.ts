/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Merge durability (openspec factory-outcomes-over-time, D5/D6): what a merged
 * run's change became in the 14 days after its merge. The states and their
 * transitions, and the pure rule that finds a signal in what the host
 * answered. Nothing here, nor any result, changes a run.
 */

import type {
  FactoryDurabilityFigures,
  FactoryMergeSignal,
  FactoryMergeState,
} from '@funny/shared/contracts/factory-outcomes';

import type { BranchCommit, IssueActivity } from '../host/index.js';

/** How long a merged run is watched. */
export const WATCH_MS = 14 * 24 * 60 * 60 * 1000;
/** How often a watched run is checked. */
export const CHECK_INTERVAL_MS = 60 * 60 * 1000;

/**
 * The machine: a row is inserted `watching`, and leaves it once, by
 * compare-and-set, for `regressed` (a signal) or `held` (the 14 days ended
 * with none). Both are final.
 */
export const MERGE_CHECK_TRANSITIONS = {
  regressed: ['watching'],
  held: ['watching'],
} as const satisfies Record<Exclude<FactoryMergeState, 'watching'>, readonly FactoryMergeState[]>;

/** What a check found: a signal, its reference (an issue number or a commit) and when. */
export interface FoundSignal {
  signal: FactoryMergeSignal;
  ref: string;
  at: string;
}

/** The watched merge a check judges. */
export interface WatchedMerge {
  mergedAt: string;
  watchUntil: string;
  mergeSha: string | null;
  issueNumber: number | null;
  prNumber: number | null;
}

/** What the host answered for one check. */
export interface MergeReadings {
  /** The run's issue activity since the merge; null for a run without an issue. */
  issue: IssueActivity | null;
  /** The pull request's activity since the merge; null without a pull request number. */
  pullRequest: IssueActivity | null;
  /** The commits on the branch it merged into since the merge. */
  commits: readonly BranchCommit[];
}

/** Whether `message` reverts the merge: git's `This reverts commit <sha>`, or GitHub's `Reverts o/r#<pr>`. */
function revertsMerge(message: string, merge: WatchedMerge): boolean {
  if (merge.mergeSha) {
    const named = /This reverts commit ([0-9a-f]{7,40})/gi;
    for (const match of message.matchAll(named)) {
      const sha = match[1]!.toLowerCase();
      if (merge.mergeSha.toLowerCase().startsWith(sha)) return true;
    }
  }
  if (merge.prNumber !== null) {
    const button = new RegExp(`Reverts [\\w.-]+/[\\w.-]+#${merge.prNumber}\\b`);
    if (button.test(message)) return true;
  }
  return false;
}

/**
 * The signal a check records, or null: only signals after the merge and
 * inside its 14 days count, and with several the first of `reverted`,
 * `reopened`, `follow_up`.
 */
export function signalOf(merge: WatchedMerge, readings: MergeReadings): FoundSignal | null {
  const from = Date.parse(merge.mergedAt);
  const until = Date.parse(merge.watchUntil);
  const inWindow = (at: string | null | undefined): at is string => {
    const time = at ? Date.parse(at) : Number.NaN;
    return Number.isFinite(time) && time > from && time <= until;
  };

  const revert = readings.commits
    .filter((commit) => inWindow(commit.committedAt) && revertsMerge(commit.message, merge))
    .sort((a, b) => Date.parse(a.committedAt) - Date.parse(b.committedAt))[0];
  if (revert) return { signal: 'reverted', ref: revert.sha, at: revert.committedAt };

  const reopenedAt = readings.issue?.reopenedAt;
  if (inWindow(reopenedAt)) {
    return { signal: 'reopened', ref: String(merge.issueNumber ?? ''), at: reopenedAt };
  }

  const followUp = [
    ...(readings.issue?.referencedBy ?? []),
    ...(readings.pullRequest?.referencedBy ?? []),
  ]
    .filter((ref) => inWindow(ref.createdAt))
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))[0];
  if (followUp) {
    return { signal: 'follow_up', ref: String(followUp.issueNumber), at: followUp.createdAt };
  }
  return null;
}

/**
 * How a set of watched merges turned out (the breakdown, a period): counts by
 * state and signal, and the share that held over the watches that ended.
 * Null when none was watched: runs merged before the watch existed count in
 * no durability figure.
 */
export function durabilityFiguresOf(
  checks: ReadonlyArray<{ state: FactoryMergeState; signal: FactoryMergeSignal | null }>,
): FactoryDurabilityFigures | null {
  if (checks.length === 0) return null;
  const figures: FactoryDurabilityFigures = {
    watching: 0,
    held: 0,
    reverted: 0,
    reopened: 0,
    followUp: 0,
    heldShare: null,
  };
  for (const check of checks) {
    if (check.state === 'watching') figures.watching += 1;
    else if (check.state === 'held') figures.held += 1;
    else if (check.signal === 'reverted') figures.reverted += 1;
    else if (check.signal === 'reopened') figures.reopened += 1;
    else if (check.signal === 'follow_up') figures.followUp += 1;
  }
  const ended = checks.length - figures.watching;
  figures.heldShare = ended > 0 ? figures.held / ended : null;
  return figures;
}

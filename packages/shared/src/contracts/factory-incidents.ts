/** Incidents of the issue factory: a base branch that turned red after a factory merge. */

import { z } from 'zod';

export const factoryIncidentCandidateSchema = z.object({
  issueNumber: z.number().int(),
  prUrl: z.string(),
  mergedAt: z.string(),
  /** The run's enabler: who is told. */
  userId: z.string(),
  /** The commit the merge made on the base branch, when GitHub said (absent on older incidents). */
  mergeSha: z.string().optional(),
});
export type FactoryIncidentCandidate = z.infer<typeof factoryIncidentCandidateSchema>;

/** What an incident ended up with. */
export const factoryIncidentResultSchema = z.object({
  decision: z.enum(['revert', 'escalate', 'unknown', 'unrelated']),
  reason: z.string(),
  /** The pull request named as the cause (`revert`). */
  culpritPrUrl: z.string().optional(),
  /** The pull request that reverts it, when GitHub could open one. */
  revertPrUrl: z.string().optional(),
});
export type FactoryIncidentResult = z.infer<typeof factoryIncidentResultSchema>;

/**
 * `confirming`: the failed checks run again before anybody looks at the
 * incident (openspec factory-flaky-base-recheck).
 */
export type FactoryIncidentState = 'confirming' | 'open' | 'investigating' | 'reported' | 'closed';

/** The failed checks of a red base branch, being run again. */
export interface FactoryIncidentRecheck {
  /** The checks' names. */
  checks: string[];
  /** Whether no new issue starts until it ends; false when each check had passed on the same commit. */
  holds: boolean;
}

/**
 * A base branch that turned red after a factory merge: admissions are paused
 * on the repository, except while `recheck` says they are not.
 */
export interface FactoryIncident {
  id: string;
  /** `owner/name`. */
  repo: string;
  baseBranch: string;
  state: FactoryIncidentState;
  /** The red commit of the base branch. */
  redSha: string;
  openedAt: string;
  closedAt: string | null;
  /** The merges that may have broken the branch (whose they are stays on the server). */
  candidates: Array<Omit<FactoryIncidentCandidate, 'userId'>>;
  result: FactoryIncidentResult | null;
  /** Set while `state` is `confirming`. */
  recheck?: FactoryIncidentRecheck | null;
}

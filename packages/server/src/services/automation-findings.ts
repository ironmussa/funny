/**
 * What an automation's check found, and what of it is new (openspec
 * repo-automations, D2 and D5). Pure: the store is `automation-findings-store.ts`.
 *
 * @domain subdomain: Automation
 * @domain type: domain-service
 * @domain layer: domain
 */

import { createHash } from 'node:crypto';

import { parseStoredJson } from '@funny/shared/json-validation';
import { z } from 'zod';

/** The most findings one run gives its agent; the rest wait for the next runs. */
export const FINDINGS_PER_RUN = 50;

/** The most text kept of a finding: a full batch then fits in one role input. */
const MAX_FINDING_CHARS = 3_500;

export interface SeenFinding {
  key: string;
  content: string;
}

export interface StoredFinding {
  key: string;
  firstSeenAt: string;
  handledAt: string | null;
  goneAt: string | null;
  /** The issue opened for it, or null. */
  issueNumber: number | null;
  dismissedReason: string | null;
}

/** What one good check changes, and what its agent gets. */
export interface FindingsPlan {
  /** Never seen before. */
  added: SeenFinding[];
  /** Were gone and are here again: new once more. */
  returned: SeenFinding[];
  /** Were gone and are here again, but were decided before: dismissed, or their issue is open. */
  settled: string[];
  /** Were here and no longer are. */
  gone: string[];
  /** What the agent gets: pending ones, the oldest first. */
  batch: SeenFinding[];
  /** How many pending ones do not fit in this run. */
  waiting: number;
}

const identified = z.object({ id: z.string().min(1) });

/** What identifies a line: the `id` of a JSON object that has one, else its text. */
function identityOf(line: string): string {
  if (!line.startsWith('{')) return line;
  const parsed = parseStoredJson(identified, line, 'finding');
  return parsed.ok ? `id:${parsed.value.id}` : line;
}

/** The findings of a check's lines; a repeated one counts once. */
export function findingsOf(lines: readonly string[]): SeenFinding[] {
  const found = new Map<string, SeenFinding>();
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const key = createHash('sha256').update(identityOf(line)).digest('base64url');
    if (!found.has(key)) found.set(key, { key, content: line.slice(0, MAX_FINDING_CHARS) });
  }
  return [...found.values()];
}

/** Compare what is stored with what a good check saw. `openIssues`: the automation's, now. */
export function planFindings(
  stored: readonly StoredFinding[],
  seen: readonly SeenFinding[],
  openIssues: ReadonlySet<number> = new Set(),
): FindingsPlan {
  const known = new Map(stored.map((finding) => [finding.key, finding]));
  const present = new Set(seen.map((finding) => finding.key));
  const added = seen.filter((finding) => !known.has(finding.key));
  const isDecided = ({ dismissedReason, issueNumber }: StoredFinding) =>
    dismissedReason !== null || (issueNumber !== null && openIssues.has(issueNumber));
  const cameBack = (key: string, decided: boolean) => {
    const before = known.get(key);
    return !!before?.goneAt && isDecided(before) === decided;
  };
  const returned = seen.filter(({ key }) => cameBack(key, false));
  const settled = seen.flatMap(({ key }) => (cameBack(key, true) ? [key] : []));
  const gone = stored.flatMap(({ key, goneAt }) => (goneAt || present.has(key) ? [] : [key]));

  // One that stayed and was not handled is older than the ones of this check.
  const stayed = seen
    .flatMap((finding) => {
      const before = known.get(finding.key);
      return before && !before.goneAt && !before.handledAt
        ? [{ finding, since: before.firstSeenAt }]
        : [];
    })
    .sort((a, b) => a.since.localeCompare(b.since))
    .map(({ finding }) => finding);
  const isNew = new Set([...added, ...returned]);
  const pending = [...stayed, ...seen.filter((finding) => isNew.has(finding))];
  const batch = pending.slice(0, FINDINGS_PER_RUN);
  return { added, returned, settled, gone, batch, waiting: pending.length - batch.length };
}

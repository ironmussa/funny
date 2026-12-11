/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Matches an open issue's labels against the repository's declared `intake`
 * entries in file order, falling back to the factory's single label and flow
 * when no `intake` list is declared.
 */

import type { FactoryIntakeEntry } from '@funny/shared/contracts/factory-definition';

/**
 * Return the first matching `{ label, flow }` entry in file order, or null if
 * none of the issue's labels match.
 */
export function matchIntakeEntry(
  issueLabels: readonly string[],
  intakeEntries: readonly FactoryIntakeEntry[] | undefined,
  fallback: FactoryIntakeEntry,
): FactoryIntakeEntry | null {
  const labelSet = new Set(issueLabels.map((l) => l.trim().toLowerCase()));
  const entries = intakeEntries && intakeEntries.length > 0 ? intakeEntries : [fallback];
  for (const entry of entries) {
    if (labelSet.has(entry.label.trim().toLowerCase())) {
      return entry;
    }
  }
  return null;
}

/**
 * Validate that every flow named by `intakeEntries` is available and
 * proof-ready. Returns error strings naming any invalid entry.
 */
export function findUnreadyIntakeFlows(
  intakeEntries: readonly FactoryIntakeEntry[],
  isFlowReady: (flowName: string) => { ready: true } | { ready: false; reason: string },
): string[] {
  const errors: string[] = [];
  for (const entry of intakeEntries) {
    const check = isFlowReady(entry.flow);
    if (!check.ready) {
      errors.push(`intake[${entry.label}] -> "${entry.flow}": ${check.reason}`);
    }
  }
  return errors;
}

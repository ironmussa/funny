/**
 * The permanent issues of a project's automations (openspec repo-automations,
 * D7), as the issue factory asks about them: it does not work on one, since
 * its work is in its sub-issues. Database only, so the factory can import it.
 *
 * @domain subdomain: Automation
 * @domain type: repository
 * @domain layer: infrastructure
 */

import { and, asc, eq, isNotNull, isNull } from 'drizzle-orm';

import { db, dbAll } from '../db/index.js';
import { automationFindings, automations } from '../db/schema.js';

/** Sub-issues a refusal names; the rest are on the issue itself. */
const NAMED_SUB_ISSUES = 10;

/** Why the factory does not take each permanent issue of `projectId`, by issue number. */
export async function permanentIssueRefusals(projectId: string): Promise<Map<number, string>> {
  const rows = await dbAll<{ name: string; permanentIssue: number | null; sub: number | null }>(
    db
      .selectDistinct({
        name: automations.name,
        permanentIssue: automations.permanentIssue,
        sub: automationFindings.issueNumber,
      })
      .from(automations)
      .leftJoin(
        automationFindings,
        and(eq(automationFindings.automationId, automations.id), isNull(automationFindings.goneAt)),
      )
      .where(and(eq(automations.projectId, projectId), isNotNull(automations.permanentIssue)))
      .orderBy(asc(automationFindings.issueNumber)),
  );
  const found = new Map<number, { name: string; subs: string[] }>();
  for (const { name, permanentIssue, sub } of rows) {
    if (permanentIssue === null) continue;
    const entry = found.get(permanentIssue) ?? { name, subs: [] };
    if (sub !== null) entry.subs.push(`#${sub}`);
    found.set(permanentIssue, entry);
  }
  return new Map(
    [...found].map(([number, { name, subs }]) => {
      const instead =
        subs.length > 0
          ? `send its sub-issues instead (${subs.slice(0, NAMED_SUB_ISSUES).join(', ')}${subs.length > NAMED_SUB_ISSUES ? ', …' : ''})`
          : 'it has no sub-issue to work on now';
      return [number, `#${number} collects the issues of the automation "${name}": ${instead}.`];
    }),
  );
}

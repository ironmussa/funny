/**
 * The findings of the automations' checks in the server's database. What to
 * write is decided by `planFindings`.
 *
 * @domain subdomain: Automation
 * @domain type: repository
 * @domain layer: infrastructure
 */

import { and, eq, inArray, isNotNull, isNull, or } from 'drizzle-orm';

import { db, dbAll, dbRun } from '../db/index.js';
import { automationFindings as findings } from '../db/schema.js';
import type { FindingsPlan, StoredFinding } from './automation-findings.js';

/** Rows per statement: a statement takes a limited number of parameters. */
const CHUNK = 400;

function chunksOf<T>(items: readonly T[]): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) chunks.push(items.slice(i, i + CHUNK));
  return chunks;
}

export function listFindings(automationId: string): Promise<StoredFinding[]> {
  return dbAll<StoredFinding>(
    db
      .select({
        key: findings.key,
        firstSeenAt: findings.firstSeenAt,
        handledAt: findings.handledAt,
        goneAt: findings.goneAt,
        issueNumber: findings.issueNumber,
        dismissedReason: findings.dismissedReason,
      })
      .from(findings)
      .where(eq(findings.automationId, automationId)),
  );
}

/** Store what a good check saw. Safe to repeat: a run cut halfway is completed by the next. */
export async function saveFindings(
  automationId: string,
  plan: FindingsPlan,
  at: string,
): Promise<void> {
  const ofAutomation = eq(findings.automationId, automationId);
  for (const keys of chunksOf(plan.gone)) {
    await dbRun(
      db
        .update(findings)
        .set({ goneAt: at })
        .where(and(ofAutomation, inArray(findings.key, keys))),
    );
  }
  for (const chunk of chunksOf(plan.returned)) {
    const keys = chunk.map((finding) => finding.key);
    await dbRun(
      db
        .update(findings)
        .set({
          goneAt: null,
          handledAt: null,
          runId: null,
          firstSeenAt: at,
          issueNumber: null,
          issueUrl: null,
          issueAskedAt: null,
          dismissedReason: null,
        })
        .where(and(ofAutomation, inArray(findings.key, keys))),
    );
  }
  for (const keys of chunksOf(plan.settled)) {
    await dbRun(
      db
        .update(findings)
        .set({ goneAt: null })
        .where(and(ofAutomation, inArray(findings.key, keys))),
    );
  }
  for (const chunk of chunksOf(plan.added)) {
    await dbRun(
      db
        .insert(findings)
        .values(
          chunk.map((finding) => ({ ...finding, automationId, firstSeenAt: at, lastSeenAt: at })),
        )
        .onConflictDoNothing(),
    );
  }
  await dbRun(
    db
      .update(findings)
      .set({ lastSeenAt: at })
      .where(and(ofAutomation, isNull(findings.goneAt))),
  );
}

/** Record that `runId` gives these findings to its agent. */
export async function giveFindings(
  automationId: string,
  runId: string,
  keys: readonly string[],
): Promise<void> {
  await dbRun(
    db
      .update(findings)
      .set({ runId })
      .where(and(eq(findings.automationId, automationId), inArray(findings.key, [...keys]))),
  );
}

/** The run completed: the findings it was given are handled. */
export async function markFindingsHandled(
  automationId: string,
  runId: string,
  at: string,
): Promise<void> {
  await dbRun(
    db
      .update(findings)
      .set({ handledAt: at })
      .where(
        and(
          eq(findings.automationId, automationId),
          eq(findings.runId, runId),
          isNull(findings.handledAt),
        ),
      ),
  );
}

/** A finding as opening its issue needs it. */
export interface GivenFinding {
  key: string;
  runId: string | null;
  issueNumber: number | null;
  issueAskedAt: string | null;
  handledAt: string | null;
}

const given = {
  key: findings.key,
  runId: findings.runId,
  issueNumber: findings.issueNumber,
  issueAskedAt: findings.issueAskedAt,
  handledAt: findings.handledAt,
};

/** The findings `runId` gave its agent. */
export function findingsOfRun(automationId: string, runId: string): Promise<GivenFinding[]> {
  return dbAll<GivenFinding>(
    db
      .select(given)
      .from(findings)
      .where(and(eq(findings.automationId, automationId), eq(findings.runId, runId))),
  );
}

/** Which of these runs gave their agent findings that nothing was decided about yet. */
export async function runsWithUndecidedFindings(runIds: readonly string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (const ids of chunksOf(runIds)) {
    const rows = await dbAll<{ runId: string | null }>(
      db
        .selectDistinct({ runId: findings.runId })
        .from(findings)
        .where(
          and(
            inArray(findings.runId, ids),
            isNull(findings.handledAt),
            isNull(findings.issueNumber),
          ),
        ),
    );
    for (const { runId } of rows) if (runId) found.add(runId);
  }
  return found;
}

/** The findings whose issue was asked for and whose answer was never stored. */
export function findingsWithoutAnswer(automationId: string): Promise<GivenFinding[]> {
  return dbAll<GivenFinding>(
    db
      .select(given)
      .from(findings)
      .where(
        and(
          eq(findings.automationId, automationId),
          isNotNull(findings.issueAskedAt),
          isNull(findings.issueNumber),
        ),
      ),
  );
}

/** Every issue the automation opened for a finding it still knows. */
export async function issueNumbersOf(automationId: string): Promise<number[]> {
  const rows = await dbAll<{ issueNumber: number | null }>(
    db
      .selectDistinct({ issueNumber: findings.issueNumber })
      .from(findings)
      .where(and(eq(findings.automationId, automationId), isNotNull(findings.issueNumber))),
  );
  return rows.flatMap(({ issueNumber }) => issueNumber ?? []);
}

type Decision =
  | { issueAskedAt: string }
  | { issueNumber: number; issueUrl: string; handledAt: string }
  | { dismissedReason: string; handledAt: string };

/** Store what was decided about findings that have no issue yet. */
export async function decideFindings(
  automationId: string,
  keys: readonly string[],
  decision: Decision,
): Promise<void> {
  await dbRun(
    db
      .update(findings)
      .set(decision)
      .where(
        and(
          eq(findings.automationId, automationId),
          inArray(findings.key, [...keys]),
          isNull(findings.issueNumber),
        ),
      ),
  );
}

/** Forget an automation's findings: it moved to another repository. */
export async function forgetFindings(automationId: string): Promise<void> {
  await dbRun(db.delete(findings).where(eq(findings.automationId, automationId)));
}

/** A decided finding of a run, as its history shows it. */
export interface DecidedFinding {
  runId: string | null;
  key: string;
  content: string;
  issueNumber: number | null;
  issueUrl: string | null;
  dismissedReason: string | null;
}

/** What was decided about the findings of these runs. */
export async function decidedFindings(runIds: readonly string[]): Promise<DecidedFinding[]> {
  const found: DecidedFinding[] = [];
  for (const ids of chunksOf(runIds)) {
    const rows = await dbAll<DecidedFinding>(
      db
        .select({
          runId: findings.runId,
          key: findings.key,
          content: findings.content,
          issueNumber: findings.issueNumber,
          issueUrl: findings.issueUrl,
          dismissedReason: findings.dismissedReason,
        })
        .from(findings)
        .where(
          and(
            inArray(findings.runId, ids),
            or(isNotNull(findings.issueNumber), isNotNull(findings.dismissedReason)),
          ),
        )
        .orderBy(findings.issueNumber, findings.key),
    );
    found.push(...rows);
  }
  return found;
}

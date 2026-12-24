/**
 * The findings of the automations' checks in the server's database. What to
 * write is decided by `planFindings`.
 *
 * @domain subdomain: Automation
 * @domain type: repository
 * @domain layer: infrastructure
 */

import { and, eq, inArray, isNull } from 'drizzle-orm';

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
        .set({ goneAt: null, handledAt: null, runId: null, firstSeenAt: at })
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

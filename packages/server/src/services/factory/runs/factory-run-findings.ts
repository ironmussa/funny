/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * What the agent implementing a run noticed outside its ticket (openspec
 * project-orchestrator-tools, D8). The only writer of `factory_run_findings`:
 * every transition is a compare-and-set on the stored state
 * (docs/architecture/state-machines.md), so two orchestrators cannot open two
 * issues for one finding. No gate reads this table, and nothing here changes
 * a run.
 *
 * | From                          | Event                 | To                          |
 * |-------------------------------|-----------------------|-----------------------------|
 * | (none)                        | the agent reports it  | `open`                      |
 * | `open`                        | an open is claimed    | `issue_opened`, no number   |
 * | `issue_opened`, no number     | the issue was opened  | `issue_opened`, its number  |
 * | `issue_opened`, no number     | the open failed/stale | `open`                      |
 * | `open`                        | dismissed             | `dismissed`                 |
 */

import {
  MAX_FINDINGS_PER_RUN,
  type FactoryFindingKind,
  type FactoryFindingState,
  type FactoryRunFinding,
} from '@funny/shared/contracts/factory-findings';
import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { and, asc, count, eq, gt, inArray, isNotNull, isNull, lt } from 'drizzle-orm';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { db } from '../../../db/index.js';
import { factoryRunFindings } from '../../../db/schema.js';
import { noticeFactoryChange } from '../notices/index.js';

/** Each transition and the states it may start from. */
const FINDING_TRANSITIONS = {
  claim: { from: ['open'], to: 'issue_opened' },
  settle: { from: ['issue_opened'], to: 'issue_opened' },
  release: { from: ['issue_opened'], to: 'open' },
  dismiss: { from: ['open'], to: 'dismissed' },
} as const satisfies Record<
  string,
  { from: readonly FactoryFindingState[]; to: FactoryFindingState }
>;

export type FindingsError =
  | { kind: 'storage'; message: string }
  | { kind: 'limit'; message: string };

/** A finding with the fields the server alone reads. */
export interface FindingRecord extends FactoryRunFinding {
  factoryId: string;
  threadId: string;
  claimedAt: string | null;
}

export interface NewFinding {
  runId: string;
  factoryId: string;
  threadId: string;
  kind: FactoryFindingKind;
  title: string;
  detail: string;
  paths: string[];
}

/** The outcome of a claim: won (open the issue now), or the finding as it stands. */
export type FindingClaim =
  | { kind: 'won'; finding: FindingRecord }
  | { kind: 'lost'; finding: FindingRecord | null };

type Row = typeof factoryRunFindings.$inferSelect;

const storage = (cause: unknown): FindingsError => ({
  kind: 'storage',
  message: errorMessage(cause),
});

const pathsSchema = z.array(z.string());

const KINDS: readonly FactoryFindingKind[] = ['bug', 'flaky-test', 'debt', 'follow-up'];
const STATES: readonly FactoryFindingState[] = ['open', 'issue_opened', 'dismissed'];

function toRecord(row: Row): FindingRecord {
  const paths = parseStoredJson(pathsSchema, row.paths, 'finding paths');
  return {
    id: row.id,
    runId: row.runId,
    factoryId: row.factoryId,
    threadId: row.threadId,
    kind: KINDS.find((kind) => kind === row.kind) ?? 'follow-up',
    title: row.title,
    detail: row.detail,
    paths: paths.ok ? paths.value : [],
    state: STATES.find((state) => state === row.state) ?? 'open',
    issueNumber: row.issueNumber ?? null,
    claimedAt: row.claimedAt ?? null,
    dismissReason: row.dismissReason ?? null,
    createdAt: row.createdAt,
  };
}

/** The finding as the board and an agent read it. */
export function publicFinding(record: FindingRecord): FactoryRunFinding {
  const { factoryId: _factory, threadId: _thread, claimedAt: _claimed, ...finding } = record;
  return finding;
}

const fromStates = (transition: keyof typeof FINDING_TRANSITIONS) =>
  inArray(factoryRunFindings.state, [...FINDING_TRANSITIONS[transition].from]);

export function createFindingsRepository(newId: () => string = () => crypto.randomUUID()) {
  const get = (id: string): ResultAsync<FindingRecord | null, FindingsError> =>
    ResultAsync.fromPromise(
      db.select().from(factoryRunFindings).where(eq(factoryRunFindings.id, id)),
      storage,
    ).map(([row]) => (row ? toRecord(row) : null));

  /** Runs one compare-and-set; true when it changed the row. */
  const compareAndSet = (
    where: ReturnType<typeof and>,
    set: Partial<Row>,
  ): ResultAsync<boolean, FindingsError> =>
    ResultAsync.fromPromise(
      db
        .update(factoryRunFindings)
        .set({ ...set, updatedAt: new Date().toISOString() })
        .where(where)
        .returning({
          id: factoryRunFindings.id,
          factoryId: factoryRunFindings.factoryId,
          runId: factoryRunFindings.runId,
        }),
      storage,
    ).map((rows) => {
      if (rows.length > 0)
        noticeFactoryChange({
          factoryId: rows[0].factoryId,
          runId: rows[0].runId,
          kind: 'finding',
        });
      return rows.length > 0;
    });

  return {
    get,

    /** A run's findings, oldest first. */
    listForRun(runId: string): ResultAsync<FindingRecord[], FindingsError> {
      return ResultAsync.fromPromise(
        db
          .select()
          .from(factoryRunFindings)
          .where(eq(factoryRunFindings.runId, runId))
          .orderBy(asc(factoryRunFindings.createdAt)),
        storage,
      ).map((rows) => rows.map(toRecord));
    },

    /** The findings of several runs, by run, oldest first. */
    listForRuns(runIds: string[]): ResultAsync<Map<string, FindingRecord[]>, FindingsError> {
      if (runIds.length === 0) return okAsync(new Map());
      return ResultAsync.fromPromise(
        db
          .select()
          .from(factoryRunFindings)
          .where(inArray(factoryRunFindings.runId, runIds))
          .orderBy(asc(factoryRunFindings.createdAt)),
        storage,
      ).map((rows) => {
        const byRun = new Map<string, FindingRecord[]>();
        for (const row of rows) {
          const list = byRun.get(row.runId) ?? [];
          list.push(toRecord(row));
          byRun.set(row.runId, list);
        }
        return byRun;
      });
    },

    /** The findings of a factory created after `since` (ISO), oldest first. */
    createdSince(factoryId: string, since: string): ResultAsync<FindingRecord[], FindingsError> {
      return ResultAsync.fromPromise(
        db
          .select()
          .from(factoryRunFindings)
          .where(
            and(
              eq(factoryRunFindings.factoryId, factoryId),
              gt(factoryRunFindings.createdAt, since),
            ),
          )
          .orderBy(asc(factoryRunFindings.createdAt)),
        storage,
      ).map((rows) => rows.map(toRecord));
    },

    /** Records a new open finding, refused past the bound per run. */
    report(finding: NewFinding): ResultAsync<FindingRecord, FindingsError> {
      return ResultAsync.fromPromise(
        db
          .select({ n: count() })
          .from(factoryRunFindings)
          .where(eq(factoryRunFindings.runId, finding.runId)),
        storage,
      ).andThen(([counted]) => {
        if ((counted?.n ?? 0) >= MAX_FINDINGS_PER_RUN) {
          return errAsync<FindingRecord, FindingsError>({
            kind: 'limit',
            message: `This run already holds ${MAX_FINDINGS_PER_RUN} findings, the most a run may. Mention anything else in your final summary.`,
          });
        }
        const now = new Date().toISOString();
        const row: Row = {
          id: newId(),
          runId: finding.runId,
          factoryId: finding.factoryId,
          threadId: finding.threadId,
          kind: finding.kind,
          title: finding.title,
          detail: finding.detail,
          paths: JSON.stringify(finding.paths),
          state: 'open',
          issueNumber: null,
          claimedAt: null,
          dismissReason: null,
          dismissedBy: null,
          createdAt: now,
          updatedAt: now,
        };
        return ResultAsync.fromPromise(db.insert(factoryRunFindings).values(row), storage).map(
          () => {
            noticeFactoryChange({
              factoryId: finding.factoryId,
              runId: finding.runId,
              kind: 'finding',
            });
            return toRecord(row);
          },
        );
      });
    },

    /** `open` → `issue_opened` with no number yet: the caller opens the issue. */
    claim(id: string): ResultAsync<FindingClaim, FindingsError> {
      const at = new Date().toISOString();
      return compareAndSet(and(eq(factoryRunFindings.id, id), fromStates('claim')), {
        state: FINDING_TRANSITIONS.claim.to,
        claimedAt: at,
      }).andThen((won) =>
        get(id).map((finding): FindingClaim =>
          won && finding ? { kind: 'won', finding } : { kind: 'lost', finding },
        ),
      );
    },

    /** Writes the number of the issue a claim opened. */
    settle(id: string, issueNumber: number): ResultAsync<boolean, FindingsError> {
      return compareAndSet(
        and(
          eq(factoryRunFindings.id, id),
          fromStates('settle'),
          isNull(factoryRunFindings.issueNumber),
        ),
        { issueNumber },
      );
    },

    /** A claim whose issue was not opened goes back to `open`. */
    release(id: string): ResultAsync<boolean, FindingsError> {
      return compareAndSet(
        and(
          eq(factoryRunFindings.id, id),
          fromStates('release'),
          isNull(factoryRunFindings.issueNumber),
        ),
        { state: FINDING_TRANSITIONS.release.to, claimedAt: null },
      );
    },

    /** Claims older than `before` (ISO) whose issue never got a number go back to `open`. */
    releaseStale(before: string): ResultAsync<number, FindingsError> {
      return ResultAsync.fromPromise(
        db
          .update(factoryRunFindings)
          .set({
            state: FINDING_TRANSITIONS.release.to,
            claimedAt: null,
            updatedAt: new Date().toISOString(),
          })
          .where(
            and(
              fromStates('release'),
              isNull(factoryRunFindings.issueNumber),
              isNotNull(factoryRunFindings.claimedAt),
              lt(factoryRunFindings.claimedAt, before),
            ),
          )
          .returning({
            id: factoryRunFindings.id,
            factoryId: factoryRunFindings.factoryId,
            runId: factoryRunFindings.runId,
          }),
        storage,
      ).map((rows) => {
        for (const row of rows)
          noticeFactoryChange({ factoryId: row.factoryId, runId: row.runId, kind: 'finding' });
        return rows.length;
      });
    },

    /** `open` → `dismissed`, with why and by whom; false when it was not open. */
    dismiss(id: string, reason: string, by: string): ResultAsync<boolean, FindingsError> {
      return compareAndSet(and(eq(factoryRunFindings.id, id), fromStates('dismiss')), {
        state: FINDING_TRANSITIONS.dismiss.to,
        dismissReason: reason,
        dismissedBy: by,
      });
    },
  };
}

export type FindingsRepository = ReturnType<typeof createFindingsRepository>;

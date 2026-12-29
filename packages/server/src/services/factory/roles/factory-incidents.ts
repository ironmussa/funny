/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: application
 *
 * Incidents (change factory-agent-roles, D10): a base branch that turned red
 * after a factory merge. A state machine with compare-and-set writers:
 *
 *   confirming ──▶ open ──▶ investigating ──▶ reported ──▶ closed
 *       │            │  ◀── release ──┘            │
 *       └────────────┴──────────────┴──────────────┴──────▶ closed
 *
 * - `confirming`: the failed checks run again (openspec
 *   factory-flaky-base-recheck); nobody was told, and admissions go on when
 *   each of them had passed on the same commit. An incident that cannot be
 *   checked again starts at `open`.
 * - `open`: the base branch is red; nobody looks at it yet.
 * - `investigating`: the sentinel's thread runs.
 *   Back to `open` with no opener when the factory that ran it lost its write
 *   access to the repository: another affected factory that has it claims it.
 * - `reported`: the sentinel answered and the enablers were told (a revert
 *   pull request was opened when it named a merge).
 * - `closed`: the base branch is green again, the sentinel found that no
 *   factory merge broke it (`closedBy = 'unrelated'`), its checks passed when
 *   run again (`closedBy = 'flaky'`), or a member closed it.
 *
 * At most one incident that is not closed exists per repository and base
 * branch (the partial unique index of migration 111), so opening one is an
 * insert that the index refuses when another is open. While one is not closed,
 * no factory on that repository admits issues, but for the case above.
 */

import {
  factoryIncidentCandidateSchema,
  factoryIncidentResultSchema,
  type FactoryIncident,
  type FactoryIncidentCandidate,
  type FactoryIncidentResult,
  type FactoryIncidentState,
} from '@funny/shared/contracts/factory';
import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { and, desc, eq, inArray, isNotNull, like, ne, sql } from 'drizzle-orm';
import { ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { db } from '../../../db/index.js';
import { factoryIncidents } from '../../../db/schema.js';

/** Each transition and the states it may start from. */
const INCIDENT_TRANSITIONS = {
  investigate: { from: ['open'], to: 'investigating' },
  report: { from: ['open', 'investigating'], to: 'reported' },
  release: { from: ['open', 'investigating'], to: 'open' },
  claim: { from: ['open'], to: 'open' },
  confirm: { from: ['confirming'], to: 'open' },
  close: { from: ['confirming', 'open', 'investigating', 'reported'], to: 'closed' },
} as const satisfies Record<
  string,
  { from: readonly FactoryIncidentState[]; to: FactoryIncidentState }
>;

export type FactoryIncidentsError = { kind: 'storage'; message: string };

const recheckSchema = z.object({
  askedAt: z.string(),
  /** Whether admissions wait for its answer. */
  holds: z.boolean(),
  checks: z.array(
    z.object({
      name: z.string(),
      /** The failed job's page: it names the job, so the re-run's failure has another. */
      url: z.string().nullable(),
      failedStep: z.string().nullable(),
      failedTests: z.array(z.string()),
      passedBefore: z.boolean(),
    }),
  ),
});
/** The re-run of an incident's failed checks: what is needed to read its answer. */
export type FactoryRecheck = z.infer<typeof recheckSchema>;

/** What closes an incident besides a member. */
const CLOSED_BY_FACTORY = new Set(['green', 'unrelated', 'flaky']);

/** An incident with what only the server reads. */
export interface FactoryIncidentRecord extends Omit<FactoryIncident, 'recheck'> {
  recheck: FactoryRecheck | null;
  candidates: FactoryIncidentCandidate[];
  /** The factory that opened it and runs its sentinel; `NO_OPENER` when it was let go. */
  openedByFactory: string;
  /** The factories whose admissions it paused. */
  affectedFactories: string[];
  sentinelThreadId: string | null;
}

/** An incident whose factory let go of it: the next one with write access claims it. */
export const NO_OPENER = '';

type Row = typeof factoryIncidents.$inferSelect;

const storage = (cause: unknown): FactoryIncidentsError => ({
  kind: 'storage',
  message: errorMessage(cause),
});

const CANDIDATES = z.array(factoryIncidentCandidateSchema);
const FACTORY_IDS = z.array(z.string());

function parsed<Schema extends z.ZodType>(
  schema: Schema,
  raw: string | null,
  label: string,
): z.output<Schema> | null {
  if (!raw) return null;
  const result = parseStoredJson(schema, raw, label);
  return result.ok ? result.value : null;
}

const STATES: readonly FactoryIncidentState[] = [
  'confirming',
  'open',
  'investigating',
  'reported',
  'closed',
];

/** Whether the incident keeps new issues from starting. */
export const pausesAdmissions = ({ state, recheck }: FactoryIncidentRecord): boolean =>
  state !== 'closed' && !(state === 'confirming' && recheck?.holds === false);

/** Of a factory's incidents, the one to show: one that pauses it before one that does not. */
const mostPressing = (incidents: FactoryIncidentRecord[]): FactoryIncidentRecord | null =>
  incidents.find(pausesAdmissions) ?? incidents[0] ?? null;

const toRecord = (row: Row): FactoryIncidentRecord => ({
  id: row.id,
  repo: row.repo,
  baseBranch: row.baseBranch,
  state: STATES.find((state) => state === row.state) ?? 'open',
  redSha: row.redSha,
  openedAt: row.openedAt,
  closedAt: row.closedAt ?? null,
  candidates: parsed(CANDIDATES, row.candidates, 'factory_incidents.candidates') ?? [],
  result: parsed(factoryIncidentResultSchema, row.result ?? null, 'factory_incidents.result'),
  openedByFactory: row.openedByFactory,
  affectedFactories:
    parsed(FACTORY_IDS, row.affectedFactories ?? null, 'factory_incidents.affected_factories') ??
    [],
  sentinelThreadId: row.sentinelThreadId ?? null,
  recheck: parsed(recheckSchema, row.recheck ?? null, 'factory_incidents.recheck'),
});

/** The incident as a member sees it (without the server's bookkeeping, nor other users' ids). */
export function publicIncident(record: FactoryIncidentRecord): FactoryIncident {
  const {
    openedByFactory: _opener,
    affectedFactories: _affected,
    sentinelThreadId: _thread,
    recheck,
    ...incident
  } = record;
  return {
    ...incident,
    recheck:
      record.state === 'confirming' && recheck
        ? { checks: recheck.checks.map((check) => check.name), holds: recheck.holds }
        : null,
    candidates: incident.candidates.map(({ userId: _user, ...candidate }) => candidate),
  };
}

export interface OpenIncidentInput {
  repo: string;
  baseBranch: string;
  redSha: string;
  candidates: FactoryIncidentCandidate[];
  factoryId: string;
  /** Its failed checks are about to run again: it opens as `confirming`. */
  recheck?: Omit<FactoryRecheck, 'askedAt'>;
}

export function createFactoryIncidentsRepository(
  deps: { newId: () => string; now: () => Date } = {
    newId: () => crypto.randomUUID(),
    now: () => new Date(),
  },
) {
  /** Move an incident along `transition`, only from its legal states; whether it moved. */
  const move = (
    id: string,
    transition: keyof typeof INCIDENT_TRANSITIONS,
    changes: Partial<Row>,
    /** Only while this factory is its opener. */
    openedBy?: string,
  ): ResultAsync<boolean, FactoryIncidentsError> => {
    const { from, to } = INCIDENT_TRANSITIONS[transition];
    return ResultAsync.fromPromise(
      db
        .update(factoryIncidents)
        .set({ ...changes, state: to })
        .where(
          and(
            eq(factoryIncidents.id, id),
            inArray(factoryIncidents.state, [...from]),
            openedBy === undefined ? undefined : eq(factoryIncidents.openedByFactory, openedBy),
          ),
        )
        .returning({ id: factoryIncidents.id }),
      storage,
    ).map((rows) => rows.length > 0);
  };

  const notClosed = ne(factoryIncidents.state, 'closed');

  return {
    /** The incident of a repository's base branch that is not closed, or null. */
    active(
      repo: string,
      baseBranch: string,
    ): ResultAsync<FactoryIncidentRecord | null, FactoryIncidentsError> {
      return ResultAsync.fromPromise(
        db
          .select()
          .from(factoryIncidents)
          .where(
            and(
              eq(factoryIncidents.repo, repo),
              eq(factoryIncidents.baseBranch, baseBranch),
              notClosed,
            ),
          ),
        storage,
      ).map((rows) => (rows[0] ? toRecord(rows[0]) : null));
    },

    /** Every not-closed incident of a repository (one per base branch). */
    activeForRepo(repo: string): ResultAsync<FactoryIncidentRecord[], FactoryIncidentsError> {
      return ResultAsync.fromPromise(
        db
          .select()
          .from(factoryIncidents)
          .where(and(eq(factoryIncidents.repo, repo), notClosed)),
        storage,
      ).map((rows) => rows.map(toRecord));
    },

    /** The newest closed incident of a repository's base branch, or null. */
    lastClosed(
      repo: string,
      baseBranch: string,
    ): ResultAsync<
      | (FactoryIncidentRecord & {
          closedBy: string | null;
          /** The commit a member closed it at, or null when they did not close it. */
          closedByMemberAt: string | null;
        })
      | null,
      FactoryIncidentsError
    > {
      return ResultAsync.fromPromise(
        db
          .select()
          .from(factoryIncidents)
          .where(
            and(
              eq(factoryIncidents.repo, repo),
              eq(factoryIncidents.baseBranch, baseBranch),
              eq(factoryIncidents.state, 'closed'),
            ),
          )
          .orderBy(desc(factoryIncidents.openedAt))
          .limit(1),
        storage,
      ).map(([row]) => {
        if (!row) return null;
        const closedBy = row.closedBy ?? null;
        const byMember = closedBy !== null && !CLOSED_BY_FACTORY.has(closedBy);
        return {
          ...toRecord(row),
          closedBy,
          closedByMemberAt: byMember ? (row.seenSha ?? row.redSha) : null,
        };
      });
    },

    /** Whether the failed checks of commit `sha` of a base branch were already run again. */
    wasRechecked(
      repo: string,
      baseBranch: string,
      sha: string,
    ): ResultAsync<boolean, FactoryIncidentsError> {
      return ResultAsync.fromPromise(
        db
          .select({ id: factoryIncidents.id })
          .from(factoryIncidents)
          .where(
            and(
              eq(factoryIncidents.repo, repo),
              eq(factoryIncidents.baseBranch, baseBranch),
              eq(factoryIncidents.redSha, sha),
              isNotNull(factoryIncidents.recheck),
            ),
          )
          .limit(1),
        storage,
      ).map((rows) => rows.length > 0);
    },

    /** The not-closed incident that paused `factoryId`, or null. */
    activeForFactory(
      factoryId: string,
    ): ResultAsync<FactoryIncidentRecord | null, FactoryIncidentsError> {
      return ResultAsync.fromPromise(
        db
          .select()
          .from(factoryIncidents)
          .where(
            and(
              notClosed,
              // Narrowed in SQL (a JSON array); the exact match is below.
              like(factoryIncidents.affectedFactories, `%${JSON.stringify(factoryId)}%`),
            ),
          ),
        storage,
      ).map((rows) =>
        mostPressing(
          rows.map(toRecord).filter((incident) => incident.affectedFactories.includes(factoryId)),
        ),
      );
    },

    /**
     * Open an incident, unless the repository's base branch already has one
     * that is not closed (the unique index refuses the insert): a
     * compare-and-set. Resolves the incident opened, or null.
     */
    open(
      input: OpenIncidentInput,
    ): ResultAsync<FactoryIncidentRecord | null, FactoryIncidentsError> {
      const openedAt = deps.now().toISOString();
      const row: Row = {
        id: deps.newId(),
        repo: input.repo,
        baseBranch: input.baseBranch,
        state: input.recheck ? 'confirming' : 'open',
        redSha: input.redSha,
        candidates: JSON.stringify(input.candidates),
        openedByFactory: input.factoryId,
        affectedFactories: JSON.stringify([input.factoryId]),
        sentinelThreadId: null,
        result: null,
        openedAt,
        closedAt: null,
        closedBy: null,
        recheck: input.recheck ? JSON.stringify({ ...input.recheck, askedAt: openedAt }) : null,
        seenSha: null,
      };
      return ResultAsync.fromPromise(
        db
          .insert(factoryIncidents)
          .values(row)
          .onConflictDoNothing()
          .returning({ id: factoryIncidents.id }),
        storage,
      ).map((rows) => (rows.length > 0 ? toRecord(row) : null));
    },

    /** Note that the incident paused `factoryId` too (its members may close it). */
    noteAffected(
      incident: FactoryIncidentRecord,
      factoryId: string,
    ): ResultAsync<void, FactoryIncidentsError> {
      if (incident.affectedFactories.includes(factoryId)) {
        return ResultAsync.fromSafePromise(Promise.resolve(undefined));
      }
      const affected = [...incident.affectedFactories, factoryId];
      return ResultAsync.fromPromise(
        db
          .update(factoryIncidents)
          .set({ affectedFactories: JSON.stringify(affected) })
          .where(and(eq(factoryIncidents.id, incident.id), notClosed)),
        storage,
      ).map(() => undefined);
    },

    /** Note the red commit the base branch is at now: a member's close holds for it. */
    noteSeen(id: string, sha: string): ResultAsync<void, FactoryIncidentsError> {
      return ResultAsync.fromPromise(
        db
          .update(factoryIncidents)
          .set({ seenSha: sha })
          .where(
            and(
              eq(factoryIncidents.id, id),
              notClosed,
              ne(sql`COALESCE(${factoryIncidents.seenSha}, ${factoryIncidents.redSha})`, sha),
            ),
          ),
        storage,
      ).map(() => undefined);
    },

    /**
     * `confirming → open`: the failure is real, seen by `factoryId`, which
     * investigates it. `at` when it was confirmed on a later commit of the
     * branch, with the merges that may have broken that one.
     */
    confirm: (
      id: string,
      factoryId: string,
      at?: { redSha: string; candidates: FactoryIncidentCandidate[] },
    ) =>
      move(id, 'confirm', {
        openedByFactory: factoryId,
        ...(at && { redSha: at.redSha, candidates: JSON.stringify(at.candidates) }),
      }),

    /** `open → investigating`: the sentinel's thread started. */
    investigating: (id: string, threadId: string) =>
      move(id, 'investigate', { sentinelThreadId: threadId }),

    /** `open | investigating → open`, with no opener: `factoryId` may not answer it any more. */
    release: (id: string, factoryId: string) =>
      move(id, 'release', { openedByFactory: NO_OPENER, sentinelThreadId: null }, factoryId),

    /** Take over an incident its opener let go of; whether `factoryId` got it. */
    claim: (id: string, factoryId: string) =>
      move(id, 'claim', { openedByFactory: factoryId }, NO_OPENER),

    /** `open | investigating → reported`: what the sentinel answered and what was done. */
    report: (id: string, result: FactoryIncidentResult) =>
      move(id, 'report', { result: JSON.stringify(result) }),

    /**
     * Close it: `by` is a user id, `green` when the base branch recovered,
     * `unrelated` when the sentinel found no factory merge behind it, or
     * `flaky` when its failed checks passed when run again.
     */
    close: (id: string, by: string) =>
      move(id, 'close', { closedAt: deps.now().toISOString(), closedBy: by }),

    get(id: string): ResultAsync<FactoryIncidentRecord | null, FactoryIncidentsError> {
      return ResultAsync.fromPromise(
        db.select().from(factoryIncidents).where(eq(factoryIncidents.id, id)),
        storage,
      ).map((rows) => (rows[0] ? toRecord(rows[0]) : null));
    },
  };
}

export type FactoryIncidentsRepository = ReturnType<typeof createFactoryIncidentsRepository>;

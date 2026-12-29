/**
 * @domain subdomain: Workflow Engine
 * @domain subdomain-type: supporting
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * The workflow engine's journal on the server (change workflow-dag-engine,
 * D6): node executions in `workflow_node_executions` for the factory and in
 * `workflow_run_executions` for workflow runs, one row per
 * (run, node, visit, attempt). The engine records an execution when it
 * starts, when it checkpoints, and when it ends; a run that starts again
 * loads its rows and replays them (rules in `@funny/pipelines` journal.ts).
 *
 * The engine's context is the host's: it may hold live objects (the
 * factory's action provider and progress reporter), so a `JournalCodec`
 * says what of it is stored and how a stored value becomes a context again.
 * Rows go with their run (foreign key, ON DELETE CASCADE).
 */
import type { ExecutionStatus, Journal, JournalEntry } from '@funny/pipelines';
import { parseStoredJson } from '@funny/shared/json-validation';
import { eq } from 'drizzle-orm';
import { Result, ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { db } from '../../db/index.js';
import { workflowNodeExecutions, workflowRunExecutions } from '../../db/schema.js';

class JournalStorageError extends Error {
  constructor(cause: unknown) {
    super(
      `Workflow journal storage failed: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
    this.name = 'JournalStorageError';
  }
}

const storage = (cause: unknown) => new JournalStorageError(cause);

const STATUSES = ['running', 'succeeded', 'failed', 'skipped', 'cancelled'] as const;
const STATUS_SCHEMA = z.enum(STATUSES);

/** One stored execution, with its JSON fields still undecoded by the host's codec. */
export interface StoredExecution {
  runId: string;
  nodeId: string;
  visit: string;
  attempt: number;
  status: ExecutionStatus;
  /** The stored output (what the codec encoded), or undefined. */
  output?: unknown;
  error?: string;
  data?: unknown;
  startedAt: number;
  finishedAt?: number;
}

type Row = typeof workflowNodeExecutions.$inferSelect;

const STORED_JSON_SCHEMA = z.json();
/** A decoded JSON column of the journal. */
export type StoredJson = z.infer<typeof STORED_JSON_SCHEMA>;

/** An execution as read back: its output and data are the decoded JSON columns. */
export interface LoadedExecution extends Omit<StoredExecution, 'output' | 'data'> {
  output?: StoredJson;
  data?: StoredJson;
}

/** A stored JSON column, or undefined when empty; a corrupt value throws (the load fails). */
function readJson(raw: string | null, label: string): StoredJson | undefined {
  if (raw === null) return undefined;
  const parsed = parseStoredJson(STORED_JSON_SCHEMA, raw, label);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

function fromRow(row: Row): LoadedExecution {
  const stored: LoadedExecution = {
    runId: row.runId,
    nodeId: row.nodeId,
    visit: row.visit,
    attempt: row.attempt,
    status: STATUS_SCHEMA.parse(row.status),
    startedAt: row.startedAt,
  };
  const output = readJson(row.output, 'workflow execution output');
  const data = readJson(row.data, 'workflow execution data');
  if (output !== undefined) stored.output = output;
  if (data !== undefined) stored.data = data;
  if (row.error !== null) stored.error = row.error;
  if (row.finishedAt !== null) stored.finishedAt = row.finishedAt;
  return stored;
}

function toRow(e: StoredExecution): Row {
  return {
    runId: e.runId,
    nodeId: e.nodeId,
    visit: e.visit,
    attempt: e.attempt,
    status: e.status,
    output: e.output === undefined ? null : JSON.stringify(e.output),
    error: e.error ?? null,
    data: e.data === undefined ? null : JSON.stringify(e.data),
    startedAt: e.startedAt,
    finishedAt: e.finishedAt ?? null,
  };
}

/** A journal table: the factory's, or the one of workflow runs. They have the same columns. */
type JournalTable = typeof workflowNodeExecutions | typeof workflowRunExecutions;

export function createWorkflowJournalRepository(table: JournalTable = workflowNodeExecutions) {
  return {
    /** Every recorded execution of `runId`. */
    load(runId: string): ResultAsync<LoadedExecution[], JournalStorageError> {
      return ResultAsync.fromPromise(
        db.select().from(table).where(eq(table.runId, runId)),
        storage,
      ).andThen((rows) => Result.fromThrowable(() => rows.map(fromRow), storage)());
    },

    /** Insert the execution, or replace the row of the same (run, node, visit, attempt). */
    record(execution: StoredExecution): ResultAsync<void, JournalStorageError> {
      const row = toRow(execution);
      const { runId: _r, nodeId: _n, visit: _v, attempt: _a, ...changes } = row;
      return ResultAsync.fromPromise(
        db
          .insert(table)
          .values(row)
          .onConflictDoUpdate({
            target: [table.runId, table.nodeId, table.visit, table.attempt],
            set: changes,
          }),
        storage,
      ).map(() => undefined);
    },

    /** Forget a run's executions (a retry from scratch). Deleting the run does it too. */
    deleteRun(runId: string): ResultAsync<void, JournalStorageError> {
      return ResultAsync.fromPromise(db.delete(table).where(eq(table.runId, runId)), storage).map(
        () => undefined,
      );
    },
  };
}

export type WorkflowJournalRepository = ReturnType<typeof createWorkflowJournalRepository>;

/**
 * What of the engine's context a journal stores (`E`, written as JSON), and how
 * the stored JSON becomes a context again.
 */
export interface JournalCodec<T, E> {
  encode(ctx: T): E;
  decode(stored: StoredJson): T;
}

/**
 * The engine's `Journal` port over the repository. The port is
 * Promise-based: a storage failure rejects, which the engine turns into a
 * failed run (load) or a failed node (record).
 */
export function databaseJournal<T, E>(
  repository: WorkflowJournalRepository,
  codec: JournalCodec<T, E>,
): Journal<T> {
  const orThrow = <V>(result: ResultAsync<V, JournalStorageError>) =>
    result.match(
      (value) => value,
      (error) => {
        throw error;
      },
    );
  return {
    load: async (runId) => {
      const stored = await orThrow(repository.load(runId));
      return stored.map((s): JournalEntry<T> => {
        const { output, ...rest } = s;
        return output === undefined ? rest : { ...rest, output: codec.decode(output) };
      });
    },
    record: async (entry) => {
      const { output, ...rest } = entry;
      const stored: StoredExecution =
        output === undefined ? rest : { ...rest, output: codec.encode(output) };
      await orThrow(repository.record(stored));
    },
  };
}

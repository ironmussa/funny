#!/usr/bin/env bun
/**
 * The issue factory's gate audit (openspec factory-gate-outcomes, D7): per
 * gate, how many decisions it made on a project's runs, how many held them,
 * who got them past (the agent, a person on the same commit or after a
 * change, by itself), how long it held them and what its agents cost.
 *
 *   bun scripts/factory-gate-audit.ts --project <projectId> [--days 30] [--db <path>]
 *
 * Read-only, on the server's SQLite database (default `~/.funny/data.db`, or
 * `$FUNNY_DATA_DIR/data.db`). A Postgres deployment is not read yet.
 */
import { Database } from 'bun:sqlite';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import {
  summarizeGateOutcomes,
  type GateSummary,
} from '../packages/server/src/services/factory/outcomes/summarize-gate-outcomes';
import {
  readGateOutcome,
  type StoredGateOutcome,
} from '../packages/shared/src/contracts/factory-gate-outcomes';

const { values } = parseArgs({
  options: {
    project: { type: 'string' },
    days: { type: 'string', default: '30' },
    db: { type: 'string' },
  },
});

if (!values.project) {
  console.error(
    'Usage: bun scripts/factory-gate-audit.ts --project <projectId> [--days N] [--db path]',
  );
  process.exit(2);
}
if (process.env.DATABASE_URL) {
  console.error('This audit reads the SQLite database only; DATABASE_URL (Postgres) is set.');
  process.exit(2);
}

const path = values.db ?? join(process.env.FUNNY_DATA_DIR ?? join(homedir(), '.funny'), 'data.db');
const days = Number(values.days);
const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

const db = new Database(path, { readonly: true });
const hasTable = db
  .query<{ n: number }, []>(
    "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'factory_gate_outcomes'",
  )
  .get();
if (!hasTable?.n) {
  console.error(
    `${path} has no factory_gate_outcomes table yet: the server writes it from migration 180 on, once it runs this change.`,
  );
  process.exit(1);
}
const rows = db
  .query<StoredGateOutcome, [string, string]>(
    `SELECT o.id, o.run_id AS runId, o.factory_id AS factoryId, o.gate, o.head_sha AS headSha,
            o.outcome, o.reason, o.mode, o.state, o.thread_id AS threadId, o.cost_usd AS costUsd,
            o.started_at AS startedAt, o.decided_at AS decidedAt, o.resolved_by AS resolvedBy,
            o.resolved_at AS resolvedAt, o.carried_sha AS carriedSha
       FROM factory_gate_outcomes o
       JOIN factory_settings s ON s.id = o.factory_id
      WHERE s.project_id = ? AND o.decided_at >= ?
      ORDER BY o.decided_at`,
  )
  .all(values.project, since);
db.close();

const records = rows.flatMap((row) => readGateOutcome(row) ?? []);

const minutes = (ms: number | null) => (ms === null ? '-' : `${Math.round(ms / 60_000)} min`);
const line = (s: GateSummary) => ({
  gate: s.gate,
  decisions: s.decisions,
  held: s.held,
  'agent fixed': s.byAgent,
  'person, unchanged': s.byPersonUnchanged,
  'person, changed': s.byPersonChanged,
  'by itself': s.automatic,
  'still open': s.open,
  'median held': minutes(s.medianHeldMs),
  'cost (USD)': s.costUsd.toFixed(2),
});

console.log(
  `Factory gate audit: project ${values.project}, last ${days} days, ${records.length} decisions (${path})`,
);
console.table(summarizeGateOutcomes(records).map(line));
console.log(
  '"person, unchanged": a person let the same commit through, so the gate added only waiting.\n' +
    '"agent fixed": the run carried on with a new commit (a person who pushed by hand counts here too).',
);

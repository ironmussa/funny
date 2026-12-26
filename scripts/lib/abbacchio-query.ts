// Reads what funny sent to Abbacchio, for the automations' checks
// (`.funny/automations/`). The endpoint is the one the runner sends to
// (`OTLP_ENDPOINT`, which a check inherits); reading goes through `POST /api/sql`.
//
// Throws when it cannot read: no answer is not "nothing was found".

import { telemetryEndpoint } from '../test-telemetry';

const DEFAULT_ENDPOINT = 'http://localhost:4000';
/** Abbacchio's own limit for a query that names none. */
const MAX_ROWS = 10_000;
const QUERY_TIMEOUT_MS = 60_000;

const DAY_MS = 86_400_000;

/** The start of a window of `days`, in epoch milliseconds. */
export const daysAgo = (days: number, now = Date.now()) => now - days * DAY_MS;

/** The UTC day of a moment in epoch milliseconds, as `2026-12-25`. */
export const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * What a JSON column holds under `key`, as SQL. DuckDB, one of Abbacchio's two
 * storages, answers a text with its quotes and SQLite without: read it with `jsonText`.
 */
export const jsonField = (column: string, key: string) => `json_extract(${column}, '$."${key}"')`;

/** The text of a value read with `jsonField`; empty when there was none. */
export const jsonText = (value: string | number | null | undefined) =>
  String(value ?? '').replace(/^"(.*)"$/s, '$1');

/** Every row of one `SELECT` without a `LIMIT`; `Row` is what its columns are. */
export async function queryAbbacchio<Row>(sql: string): Promise<Row[]> {
  const endpoint = telemetryEndpoint(process.env) ?? DEFAULT_ENDPOINT;
  const response = await fetch(`${endpoint}/api/sql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sql: `${sql}\nLIMIT ${MAX_ROWS}` }),
    signal: AbortSignal.timeout(QUERY_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(
      `Abbacchio answered ${response.status}: ${(await response.text()).slice(0, 300)}`,
    );
  }
  const answer: { rows?: Row[] } = await response.json();
  if (!answer.rows) throw new Error('Abbacchio answered without rows');
  if (answer.rows.length >= MAX_ROWS) throw new Error(`The query has more than ${MAX_ROWS} rows`);
  return answer.rows;
}

#!/usr/bin/env bun
/**
 * One user's routed turns as training data for a router of funny's own (openspec
 * auto-model-routing, D14): one JSON line per turn, with the message, what the
 * judge said, the model it ran on, how it ended and what the user did next.
 *
 *   bun scripts/model-router/export-training-data.ts --user <username> --out turns.jsonl [--db <path>]
 *
 * The output holds that user's messages in clear. It is written only for its
 * owner to read and sent nowhere. Read-only, on the server's SQLite database
 * (default `~/.funny/data.db`, or `$FUNNY_DATA_DIR/data.db`); a Postgres
 * deployment is not read yet.
 */
import { Database } from 'bun:sqlite';
import { existsSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: { user: { type: 'string' }, out: { type: 'string' }, db: { type: 'string' } },
});

function stop(message: string): never {
  console.error(message);
  process.exit(2);
}

const { user, out } = values;
if (!user || !out) {
  stop('Usage: export-training-data.ts --user <username> --out <file.jsonl> [--db <path>]');
}
if (!values.db && process.env.DATABASE_URL) {
  stop('This export reads the SQLite database only; DATABASE_URL (Postgres) is set.');
}
if (existsSync(out)) stop(`${out} exists; choose another file.`);
const path = values.db ?? join(process.env.FUNNY_DATA_DIR ?? join(homedir(), '.funny'), 'data.db');
if (!existsSync(path)) stop(`There is no database at ${path}.`);

interface Row {
  turn: string;
  thread: string;
  message: string;
  nextMessage: string | null;
  nextModel: string | null;
  nextRouted: number;
  [column: string]: string | number | null;
}

const db = new Database(path, { readonly: true });
const rows = db
  .query<Row, [string]>(
    `SELECT t.id AS turn, t.thread_id AS thread, m.content AS message,
            t.reason, t.judge_model AS judgeModel, t.judge_version AS judgeVersion,
            t.judge_level AS judgeLevel, t.judge_ms AS judgeMs, t.difficulty,
            t.previous_level AS previousLevel, t.level, t.provider, t.model,
            t.state, t.started_at AS startedAt, t.ended_at AS endedAt, t.cost,
            t.tool_calls AS toolCalls, t.failed_tool_calls AS failedToolCalls, t.checks,
            n.content AS nextMessage, n.model AS nextModel,
            EXISTS (SELECT 1 FROM auto_model_turns r WHERE r.message_id = n.id) AS nextRouted
       FROM auto_model_turns t
       JOIN "user" u ON u.id = t.user_id
       JOIN messages m ON m.id = t.message_id
       LEFT JOIN messages n ON n.id = (
            SELECT id FROM messages
             WHERE thread_id = t.thread_id AND role = 'user' AND timestamp > m.timestamp
             ORDER BY timestamp LIMIT 1)
      WHERE u.username = ? AND t.state <> 'running'
      ORDER BY t.started_at`,
  )
  .all(user);
db.close();

const lines = rows.map(({ nextModel, nextRouted, ...turn }) =>
  JSON.stringify({
    ...turn,
    // A next message with a model nobody routed: the user stopped trusting Auto there.
    userPickedNext: nextModel && nextModel !== 'funny-auto' && !nextRouted ? nextModel : null,
  }),
);
writeFileSync(out, lines.map((line) => `${line}\n`).join(''), { mode: 0o600, flag: 'wx' });
console.log(`${lines.length} turns of ${user} written to ${out}`);

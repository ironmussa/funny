// The check of `.funny/automations/production-errors.yaml`: prints one finding
// per error the member's own funny logged three or more times in a week, on its
// server, runner or client (never a `dev:instance`, which has its own channels).
//
//   bun scripts/production-errors.ts
//
// A finding is known by its `id`: the error without its ids, numbers and paths,
// so a repeated error is one finding. `source` helps to find it in the code;
// `times` and `last` (the day, UTC) say whether it still happens.
// Fails when nothing was logged at all: that is not "no errors".

import { dayOf, daysAgo, queryAbbacchio } from './lib/abbacchio-query';
import { publicRoute, publicText } from './lib/public-text';

const CHANNELS = ['funny-server', 'funny-runtime', 'funny-client'];
const WINDOW_DAYS = 7;
const MIN_TIMES = 3;
const MAX_SOURCES = 5;

/** What a development build logs when a file is saved half-way. */
const DEV_SERVER = /^\[vite\]/;
/** The other side was away, busy or restarting: its own log has the error, if there was one. */
const AWAY =
  /Failed to fetch|websocket error|Request aborted|ECONNREFUSED|Too many requests|HTTP 50[234]|Server starting|[Rr]unner (?:connected|did not respond|tunnel unavailable)/;

/** An error as logged, and how many times. */
export interface LoggedError {
  channel: string;
  msg: string;
  data: string | null;
  times: number | string;
  /** When it was last logged, in epoch milliseconds. */
  last: number | string;
}

/** What funny's loggers attach to an error, as far as this check reads it. */
interface Details {
  error?: unknown;
  /** What a child process wrote to its error output. */
  data?: unknown;
  method?: string;
  path?: string;
  status?: number;
  stack?: string;
}

function detailsOf(data: string | null): Details {
  try {
    return JSON.parse(data ?? '{}');
  } catch {
    return {};
  }
}

/** The message a console call printed: an error object it carries, or its text without arguments. */
function messageOf(msg: string): string {
  const carried = /"__type":"Error","name":"(\w+)","message":"((?:[^"\\]|\\.)*)"/.exec(msg);
  if (carried) return `${carried[1]}: ${carried[2]}`;
  const line = msg.trim().split('\n')[0] ?? '';
  // React's warnings are templates followed by their values.
  return line.includes('%s') ? line.slice(0, line.lastIndexOf('. ') + 1) || line : line;
}

/** The repository's files a stack goes through, the innermost first. */
function sourcesOf(text: string): string[] {
  const files = new Set<string>();
  for (const [, inPackage, inClient] of text.matchAll(
    /\b(packages\/[\w./-]+\.tsx?)|:\d+\/(src\/[\w./-]+\.tsx?)/g,
  )) {
    files.add(inPackage ?? `packages/client/${inClient}`);
  }
  return [...files].slice(0, MAX_SOURCES);
}

/** What was asked for, without the ids in its path. */
function requestOf({ method, path, status }: Details): string {
  if (status === undefined) return '';
  return [method, publicRoute(path?.split('?')[0] ?? ''), status].filter(Boolean).join(' ');
}

/** Why it failed; some loggers write the whole error as JSON. */
function causeOf({ error, data }: Details): string {
  const text = String(error ?? data ?? '');
  const message = /"message":"((?:[^"\\]|\\.)*)"/.exec(text)?.[1];
  return publicText(message ?? text);
}

/** Whether it says nothing about funny's code. */
function isNoise({ msg, data }: LoggedError, { status }: Details): boolean {
  // No answer, a 4xx, which is one, or a 502 to 504: the runner was away.
  if (status !== undefined && (status < 500 || (status >= 502 && status <= 504))) return true;
  const text = `${msg}\n${data ?? ''}`;
  return DEV_SERVER.test(msg) || text.includes('dynamically imported module') || AWAY.test(text);
}

/** The findings for the errors logged, each with how many times. */
export function errorFindings(logged: readonly LoggedError[]): string[] {
  const found = new Map<string, { times: number; last: number; source: string[] }>();
  for (const row of logged) {
    const { channel, msg, times } = row;
    const detail = detailsOf(row.data);
    if (isNoise(row, detail)) continue;
    const message = publicText(messageOf(msg));
    const cause = causeOf(detail);
    const id = [channel, message, requestOf(detail), message.includes(cause) ? '' : cause]
      .filter(Boolean)
      .join(' | ');
    const known = found.get(id) ?? { times: 0, last: 0, source: [] };
    known.times += Number(times);
    known.last = Math.max(known.last, Number(row.last));
    if (known.source.length === 0) known.source = sourcesOf(`${detail.stack ?? ''}\n${msg}`);
    found.set(id, known);
  }
  return [...found]
    .filter(([, { times }]) => times >= MIN_TIMES)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, { times, last, source }]) =>
      JSON.stringify({ id, times, last: dayOf(last), source }),
    );
}

if (import.meta.main) {
  const where = `channel IN (${CHANNELS.map((channel) => `'${channel}'`).join(', ')})
    AND time >= ${daysAgo(WINDOW_DAYS)}`;
  const [logs] = await queryAbbacchio<{ lines: number | string }>(
    `SELECT COUNT(*) AS lines FROM logs WHERE ${where}`,
  );
  if (!Number(logs?.lines)) throw new Error('Abbacchio holds no log of funny to look at');
  const logged = await queryAbbacchio<LoggedError>(
    `SELECT channel, msg, MIN(data) AS data, COUNT(*) AS times, MAX(time) AS last FROM logs
     WHERE level >= 50 AND ${where}
     GROUP BY channel, msg, json_extract(data, '$.error'), json_extract(data, '$.status'),
              json_extract(data, '$.path'), json_extract(data, '$.data')
     ORDER BY channel, msg, data`,
  );
  for (const finding of errorFindings(logged)) console.log(finding);
}

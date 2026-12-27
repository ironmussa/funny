// The check of `.funny/automations/factory-failures.yaml`: the causes that stopped two
// or more runs of the issue factory, one line of JSON each, most runs first.
//
//   bun scripts/factory-failures.ts
//
// Reads, and only reads, the SQLite database of the funny of the member who has it on
// (`$FUNNY_DATA_DIR/data.db`, else `~/.funny/data.db`). Two kinds of finding:
//   failed-runs:<step>: <cause>  runs that ended failed, or wait for a person because a step failed
//   stuck-gate:<gate>:<reason>   a gate that failed runs and that the agent did not get past itself
//
// The factory also works on projects that are not public. A cause is therefore put
// together from words known here, never copied: text this file does not know is "another
// cause", and no project, repository, branch, issue or commit is printed. Waiting for a
// person is how the factory works (high risk, a question, a review): it is not a failure.
//
// A run that was retried forgets its failure, so the counts are a minimum.
// Fails without that database, or when no run started in the period.

import { Database } from 'bun:sqlite';
import { homedir } from 'node:os';
import { join } from 'node:path';

import {
  decodeFactoryRunReason,
  type FactoryRunReasonKind,
} from '../packages/shared/src/contracts/factory-run-vocabulary';
import { dayOf, daysAgo } from './lib/abbacchio-query';

const DAYS = 30;
const MIN_RUNS = 2;
/** A gate's work is to fail runs: only one that does it often is worth an issue. */
const MIN_GATE_RUNS = 5;

export interface StoppedRun {
  factoryId: string;
  /** ISO 8601. */
  startedAt: string;
  reason: string;
}

export interface GateFailure {
  runId: string;
  factoryId: string;
  gate: string;
  reason: string | null;
  decidedAt: string;
}

/** Reasons with a kind of their own that mean something broke, not that a person is asked. */
const FAILURE_KINDS: ReadonlySet<FactoryRunReasonKind> = new Set<FactoryRunReasonKind>([
  'history-rewritten',
  'merge-rounds-spent',
  'merge-queue',
  'base-moving',
  'not-pushed',
  'no-verdict',
  'proof-impossible',
  'proof-runner-offline',
]);

/** The words of a GitHub route that say what was asked for; any other part may be private. */
const ROUTE_WORDS = new Set(
  (
    'actions branches check-runs check-suites comments commits compare contents dispatches files ' +
    'git heads issues jobs labels merge merges pulls ref refs reviews rules runs status statuses'
  ).split(' '),
);

const routeOf = (path: string) =>
  path
    .split('/')
    .map((part) => (ROUTE_WORDS.has(part) ? part : '<...>'))
    .join('/');

/** How each verdict of a failed proof starts, as the server or the runner writes it. */
const PROOF_VERDICTS = [
  ['no regression test was added', 'no regression test was added'],
  ['Tests fail on the head commit', 'the tests fail on the head commit'],
  ['Tests passed on the head commit, then failed on run', 'the tests are flaky'],
  ['Inconclusive: ', 'inconclusive on the base commit'],
  ['The tests pass on the base commit', 'the tests pass on the base commit'],
] as const;

/**
 * What a regression proof's error says; nothing for any other error. Decided
 * from how the text starts: what follows may be a test's or an agent's words.
 */
function proofErrorOf(text: string): string | undefined {
  if (text.startsWith('Regression proof not run again')) {
    return 'the agent changed nothing after the regression proof failed';
  }
  const [, why] = /^Regression proof failed: ([\s\S]*)$/.exec(text) ?? [];
  if (why === undefined) return undefined;
  const verdict = PROOF_VERDICTS.find(([start]) => why.startsWith(start))?.[1];
  return verdict ? `the regression proof failed: ${verdict}` : 'the regression proof failed';
}

/** What a step's error says, in words known here. */
function errorOf(text: string): string {
  return proofErrorOf(text) ?? otherErrorOf(text);
}

/** What the error of a step that is not the proof's own says. */
function otherErrorOf(text: string): string {
  const github = /GitHub answered (\d{3}) to ([A-Z]+) \/repos\/[^/\s]+\/[^/\s]+\/([^\s?]+)/.exec(
    text,
  );
  if (github) return `GitHub answered ${github[1]} to ${github[2]} ${routeOf(github[3] ?? '')}`;
  const runner = /runner unavailable: (general-runner-offline|project-runner-offline)\b/.exec(text);
  if (runner) return `runner unavailable: ${runner[1]}`;
  const thread = /agent thread ended (failed|stopped|interrupted)\b/.exec(text);
  if (thread) return `the agent thread ended ${thread[1]}`;
  if (text.includes('The agent thread failed')) return 'the agent thread failed';
  if (text.includes('Regression proof failed')) return 'the regression proof failed';
  if (text.includes('Regression proof unavailable')) return 'the regression proof could not run';
  if (/timed out|timeout/i.test(text)) return 'timed out';
  return 'another cause';
}

/** Why a run stopped, or nothing when it waits for a person as it should. */
export function causeOf(reason: string): string | undefined {
  const decoded = decodeFactoryRunReason(reason);
  if (!decoded) return undefined;
  if (decoded.kind === 'message') {
    const step = /^([a-z_]+)\[[^\]]*\] failed: ([\s\S]*)$/.exec(decoded.text);
    if (step) return `${step[1]}: ${errorOf(step[2] ?? '')}`;
    return decoded.text.startsWith('The merge queue could not test the batch')
      ? 'merge queue: it could not test the batch'
      : `run: ${errorOf(decoded.text)}`;
  }
  return FAILURE_KINDS.has(decoded.kind) ? `run: ${decoded.kind}` : undefined;
}

const lines = <Finding extends { id: string; runs: number }>(findings: Finding[]) =>
  findings
    .sort((a, b) => b.runs - a.runs || a.id.localeCompare(b.id))
    .map((finding) => JSON.stringify(finding));

const newest = (days: readonly string[]) => (days.toSorted().at(-1) ?? '').slice(0, 10);
const projectsOf = (rows: readonly { factoryId: string }[]) =>
  new Set(rows.map(({ factoryId }) => factoryId)).size;

/** The findings for the runs that stopped. */
export function failureFindings(runs: readonly StoppedRun[]): string[] {
  const byCause = Map.groupBy(runs, ({ reason }) => causeOf(reason));
  return lines(
    [...byCause].flatMap(([cause, all]) =>
      cause === undefined || all.length < MIN_RUNS
        ? []
        : {
            id: `failed-runs:${cause}`,
            runs: all.length,
            projects: projectsOf(all),
            lastStarted: newest(all.map(({ startedAt }) => startedAt)),
          },
    ),
  );
}

/** The findings for the gates; `failures` has none that an agent resolved. */
export function gateFindings(failures: readonly GateFailure[]): string[] {
  // A reason is a code of the server, but it is stored as text: only its known shape is kept.
  const codeOf = (reason: string | null) =>
    reason !== null && /^[a-z]+(?:-[a-z]+)*$/.test(reason) ? reason : 'another reason';
  return lines(
    Map.groupBy(failures, ({ gate, reason }) => `${gate}:${codeOf(reason)}`)
      .entries()
      .map(([name, all]) => ({
        id: `stuck-gate:${name}`,
        runs: new Set(all.map(({ runId }) => runId)).size,
        failures: all.length,
        projects: projectsOf(all),
        last: newest(all.map(({ decidedAt }) => decidedAt)),
      }))
      .filter(({ runs }) => runs >= MIN_GATE_RUNS)
      .toArray(),
  );
}

if (import.meta.main) {
  if (process.env.DATABASE_URL)
    throw new Error('only the SQLite database is read, not DATABASE_URL');
  const path = join(process.env.FUNNY_DATA_DIR ?? join(homedir(), '.funny'), 'data.db');
  const db = new Database(path, { readonly: true });
  const since = `${dayOf(daysAgo(DAYS))}T00:00:00.000Z`;
  const started = db
    .query<{ n: number }, [string]>('SELECT count(*) AS n FROM factory_runs WHERE started_at >= ?')
    .get(since);
  if (!started?.n) throw new Error(`the factory of this machine started no run in ${DAYS} days`);
  const runs = db
    .query<StoppedRun, [string]>(
      `SELECT factory_id AS factoryId, started_at AS startedAt, failure_reason AS reason
         FROM factory_runs
        WHERE started_at >= ? AND failure_reason IS NOT NULL
          AND state IN ('failed', 'waiting_human')`,
    )
    .all(since);
  const failures = db
    .query<GateFailure, [string]>(
      `SELECT run_id AS runId, factory_id AS factoryId, gate, reason, decided_at AS decidedAt
         FROM factory_gate_outcomes
        WHERE decided_at >= ? AND outcome = 'fail' AND COALESCE(resolved_by, '') <> 'agent'`,
    )
    .all(since);
  db.close();
  for (const finding of [...failureFindings(runs), ...gateFindings(failures)]) console.log(finding);
}

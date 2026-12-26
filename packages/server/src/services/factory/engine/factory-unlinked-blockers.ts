/**
 * Says on a run which open issues its issue's `## Blocked by` section names
 * and the tracker's "blocked by" relation lacks (issue #798). Only a notice:
 * it runs after the tick's admission, decides nothing, and a read that fails
 * leaves the run as it is, looked at again next tick.
 *
 * @domain subdomain: Issue Factory
 * @domain type: app-service
 * @domain layer: application
 */

import { FACTORY_RUN_IN_FLIGHT_STATES } from '@funny/shared/contracts/factory';

import { namedBlockers } from '../admission/index.js';
import type { FactoryIssueDetail, FactoryRepoReader, IssueBlocker } from '../host/index.js';
import type { FactoryRunView } from '../runs/index.js';
import { tryReadIssues } from './factory-watcher-reads.js';
import type { FactoryWatcherContext } from './factory-watcher-state.js';

/** At most this many runs are looked at for the first time in one tick. */
const RUNS_PER_TICK = 50;

const NOTED_STATES: ReadonlySet<FactoryRunView['state']> = new Set([
  'requested',
  ...FACTORY_RUN_IN_FLIGHT_STATES,
]);

/** What the tick's admission already read, and how it reads an issue's blockers. */
export interface NoticeReads {
  reader: FactoryRepoReader;
  issues: ReadonlyMap<number, FactoryIssueDetail | 'unreadable'>;
  /** The blockers admission read (null: unreadable). */
  blockers: ReadonlyMap<number, IssueBlocker[] | null>;
  readBlockers(issue: number): Promise<IssueBlocker[] | null>;
}

/** One run whose section is looked at now. */
interface NamingRun {
  run: FactoryRunView;
  issue: number;
  named: number[];
}

type IssuesRead = ReadonlyMap<number, FactoryIssueDetail | 'unreadable'>;

/**
 * Look at the queued and working runs that were never looked at, and at the
 * queued ones whose section changed since. An unchanged section costs no read.
 */
export async function noteUnlinkedBlockers(
  w: FactoryWatcherContext,
  factoryId: string,
  reads: NoticeReads,
): Promise<void> {
  if (w.stopped || !w.deps.github.dependencies) return;
  const open = await w.runs.listOpen(factoryId);
  if (open.isErr()) return;
  const changed = await runsNaming(w, open.value, reads);
  if (changed.length === 0) return;
  const issues = await withIssues(
    w,
    reads.reader,
    reads.issues,
    changed.flatMap((one) => one.named),
    'issues named as blockers',
  );
  if (!issues) return;
  for (const one of changed) {
    const unlinked = await unlinkedOf(one, issues, reads);
    if (unlinked) {
      await w.runs.noteUnlinkedBlockers(one.run.id, { named: one.named, unlinked });
    }
  }
}

/** The runs to look at now, with what their section names; one looked at before only loses links. */
async function runsNaming(
  w: FactoryWatcherContext,
  open: readonly FactoryRunView[],
  reads: NoticeReads,
): Promise<NamingRun[]> {
  const noted = open.flatMap((run) =>
    run.issueNumber !== null && NOTED_STATES.has(run.state)
      ? [{ run, issue: run.issueNumber }]
      : [],
  );
  const fresh = noted.flatMap(({ run, issue }) =>
    run.unlinkedBlockers || reads.issues.has(issue) ? [] : [issue],
  );
  const issues = await withIssues(
    w,
    reads.reader,
    reads.issues,
    fresh.slice(0, RUNS_PER_TICK),
    'the text of new runs',
  );
  const changed: NamingRun[] = [];
  for (const { run, issue } of noted) {
    const read = (issues ?? reads.issues).get(issue);
    if (!read || read === 'unreadable') continue;
    const named = namedBlockers({ ...read, repo: reads.reader.repo });
    const before = run.unlinkedBlockers;
    if (before && sameNumbers(before.named, named)) await dropLinked(w, run, issue, reads);
    else changed.push({ run, issue, named });
  }
  return changed;
}

/** `known` with the issues of `numbers` it lacks, read together; null when that read failed. */
async function withIssues(
  w: FactoryWatcherContext,
  reader: FactoryRepoReader,
  known: IssuesRead,
  numbers: readonly number[],
  why: string,
): Promise<IssuesRead | null> {
  const missing = [...new Set(numbers)].filter((number) => !known.has(number));
  const read = await tryReadIssues(w.deps.github, reader, missing, why);
  return read && new Map([...known, ...read]);
}

/** The named issues that are open and not linked; null when the relation cannot be read. */
async function unlinkedOf(
  { issue, named }: NamingRun,
  issues: IssuesRead,
  reads: NoticeReads,
): Promise<number[] | null> {
  const open = named.filter((number) => {
    const read = issues.get(number);
    return read && read !== 'unreadable' && read.state === 'open' && !read.pullRequest;
  });
  if (open.length === 0) return [];
  const known = reads.blockers.get(issue);
  const blockers = known === undefined ? await reads.readBlockers(issue) : known;
  return blockers && withoutLinked(open, blockers, reads.reader.repo);
}

/** Take the issues linked since the notice was made out of it, as admission read the relation. */
async function dropLinked(
  w: FactoryWatcherContext,
  run: FactoryRunView,
  issue: number,
  reads: NoticeReads,
): Promise<void> {
  const before = run.unlinkedBlockers;
  const blockers = reads.blockers.get(issue);
  if (!before || !blockers) return;
  const unlinked = withoutLinked(before.unlinked, blockers, reads.reader.repo);
  if (sameNumbers(unlinked, before.unlinked)) return;
  await w.runs.noteUnlinkedBlockers(run.id, { named: before.named, unlinked });
}

const withoutLinked = (
  numbers: readonly number[],
  blockers: readonly IssueBlocker[],
  repo: string,
): number[] =>
  numbers.filter((n) => !blockers.some((one) => one.repo === repo && one.number === n));

const sameNumbers = (a: readonly number[], b: readonly number[]): boolean =>
  a.length === b.length && a.every((number, index) => number === b[index]);

/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: application
 *
 * The issues of flaky tests (openspec factory-flaky-base-recheck, D5-D6): a
 * test that failed on a base branch and passed when run again gets one issue
 * per repository, and a comment on it each time after.
 *
 * What an issue does not tell yet is the row's `pending`. A server takes it
 * with a compare-and-set on `asked_at`, which also keeps the others away for
 * `CLAIM_MS`, writes, and clears it only if it is still what it wrote. A server
 * that stopped before it stored a new issue's number leaves `first_asked_at`:
 * the issue is looked for by its hidden marker before another is opened.
 *
 * The names come from a job's log, written by whoever wrote the code under
 * test: they are shown in code spans, on one line, with no way out of them.
 */

import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { and, eq, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { err, ok, ResultAsync, type Result } from 'neverthrow';
import { z } from 'zod';

import { db, withDatabaseTransaction } from '../../../db/index.js';
import { factoryFlakyTests } from '../../../db/schema.js';
import { log } from '../../../lib/logger.js';
import type { ServerActivities } from '../../activities/server-activities.js';
import type { FactoryRepoReader, HostCallError, IssueTracker } from '../host/index.js';
import type {
  FactoryIncidentRecord,
  FactoryIncidentsError,
  FactoryIncidentsRepository,
} from './factory-incidents.js';
import { PR_COMMENT_MARKER } from './factory-pr-comment-marker.js';

/** More failed tests than this in one job are usually one cause: one issue, for the check. */
const MAX_TESTS_PER_CHECK = 3;
/** A write that did not end is taken again after this long. */
export const CLAIM_MS = 5 * 60 * 1000;
/** A failure that could not be written for this long is given up on. */
export const GIVE_UP_MS = 24 * 60 * 60 * 1000;
/** The host's clock and this one may differ. */
const CLOCK_SPARE_MS = 5 * 60 * 1000;
const MAX_NAME = 300;
const MAX_TITLE = 200;

const failureSchema = z.object({
  check: z.string(),
  test: z.string().nullable(),
  step: z.string().nullable(),
  url: z.string().nullable(),
  sha: z.string(),
  baseBranch: z.string(),
  at: z.string(),
});
type FlakyFailure = z.infer<typeof failureSchema>;
type Row = typeof factoryFlakyTests.$inferSelect;

const keyOf = ({ check, test }: FlakyFailure): string =>
  new Bun.CryptoHasher('sha256')
    .update(JSON.stringify([check, test]))
    .digest('hex')
    .slice(0, 32);

/** What failed once on the incident's commit: each test the log named, or the check. */
function failuresOf(incident: FactoryIncidentRecord, at: string): FlakyFailure[] {
  return (incident.recheck?.checks ?? []).flatMap((check) => {
    const named = check.failedTests.length;
    const tests = named > 0 && named <= MAX_TESTS_PER_CHECK ? check.failedTests : [null];
    return tests.map((test) => ({
      check: check.name,
      test,
      step: check.failedStep,
      url: check.url,
      sha: incident.redSha,
      baseBranch: incident.baseBranch,
      at,
    }));
  });
}

/**
 * Close an incident whose checks passed when run again, and note each flaky
 * test for `factoryId` to write its issue. False when it was closed already.
 */
export function closeAsFlaky(
  incidents: Pick<FactoryIncidentsRepository, 'close'>,
  incident: FactoryIncidentRecord,
  factoryId: string,
  now: Date,
): ResultAsync<boolean, FactoryIncidentsError> {
  const at = now.toISOString();
  const work = async () => {
    const closed = await incidents.close(incident.id, 'flaky');
    if (closed.isErr()) throw new Error(closed.error.message);
    if (!closed.value) return false;
    for (const failure of failuresOf(incident, at)) {
      const seen = { lastSeenAt: at, factoryId, pending: JSON.stringify(failure) };
      await db
        .insert(factoryFlakyTests)
        .values({
          id: crypto.randomUUID(),
          repo: incident.repo,
          key: keyOf(failure),
          title: failure.test ?? failure.check,
          timesSeen: 1,
          ...seen,
        })
        .onConflictDoUpdate({
          target: [factoryFlakyTests.repo, factoryFlakyTests.key],
          set: { ...seen, timesSeen: sql`${factoryFlakyTests.timesSeen} + 1` },
        });
    }
    return true;
  };
  return ResultAsync.fromPromise(withDatabaseTransaction(work), (cause) => ({
    kind: 'storage' as const,
    message: errorMessage(cause),
  }));
}

/** A name from a log on one line, without control characters. */
const oneLine = (name: string, max: number): string => {
  const flat = name.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};
/** A name from a log as a code span: no mention, reference or markup works in one. */
const code = (name: string): string => `\`${oneLine(name, MAX_NAME).replaceAll('`', "'")}\``;

const markerOf = (key: string): string => `<!-- funny:flaky-test ${key} -->`;

const titleOf = ({ title }: Row): string =>
  // A title takes no markup; the invisible space keeps an `@name` from being one.
  `Flaky test: ${oneLine(title, MAX_TITLE).replace(/@(?=[A-Za-z0-9])/g, '@\u200B')}`;

/** What happened, as an issue or a comment says it. */
function told(failure: FlakyFailure): string {
  const { check, test, step, url, sha, baseBranch } = failure;
  const run = url && /^https:\/\/[^\s()<>]+$/.test(url) ? `[the failed run](${url})` : null;
  return [
    test
      ? `The test ${code(test)} failed on ${code(baseBranch)} after a merge, and passed when its job ran again on the same commit.`
      : `The check ${code(check)} failed on ${code(baseBranch)} after a merge, and passed when it ran again on the same commit.`,
    [
      ...(test ? [`- Check: ${code(check)}`] : []),
      ...(step ? [`- Failed step: ${code(step)}`] : []),
      `- Commit: ${sha}`,
      ...(run ? [`- Log: ${run}`] : []),
    ].join('\n'),
  ].join('\n\n');
}

const BY_FACTORY = `${PR_COMMENT_MARKER}\n_Written by the issue factory._`;

const issueBody = (row: Row, failure: FlakyFailure): string =>
  [
    told(failure),
    'Each time it happens again, the factory comments here. It does not work on this issue by itself.',
    `${markerOf(row.key)}\n${BY_FACTORY}`,
  ].join('\n\n');

const commentBody = (row: Row, failure: FlakyFailure): string =>
  [`It was flaky again (${row.timesSeen} times seen).`, told(failure), BY_FACTORY].join('\n\n');

export interface FlakyTestDeps {
  issues: Pick<
    IssueTracker,
    'getIssue' | 'createIssue' | 'markedIssues' | 'commentOnIssue' | 'reopenIssue'
  >;
  activities: Pick<ServerActivities, 'recordServerActivity'>;
  now?: () => Date;
}

interface WrittenIssue {
  number: number;
  url: string | null;
}

/** An issue somebody deleted: the host answers that it is not there. */
const isGone = ({ kind }: HostCallError): boolean => kind === 'not-found' || kind === 'invalid';

/** The issue a server opened and did not get to store, or null. */
async function lostIssue(
  { issues }: FlakyTestDeps,
  reader: FactoryRepoReader,
  row: Row,
): Promise<Result<WrittenIssue | null, HostCallError>> {
  if (row.issueNumber !== null || !row.firstAskedAt || !issues.markedIssues) return ok(null);
  const since = new Date(Date.parse(row.firstAskedAt) - CLOCK_SPARE_MS).toISOString();
  const found = await issues.markedIssues(reader, markerOf(row.key), since);
  return found.map(([issue]) => issue ?? null);
}

/** Say on the test's issue that it was flaky again; null when the issue is gone. */
async function commentAgain(
  { issues }: FlakyTestDeps,
  reader: FactoryRepoReader,
  row: Row,
  failure: FlakyFailure,
): Promise<Result<WrittenIssue | null, HostCallError>> {
  const number = row.issueNumber;
  if (number === null) return ok(null);
  const issue = await issues.getIssue(reader, number);
  if (issue.isErr()) return isGone(issue.error) ? ok(null) : err(issue.error);
  if (issue.value.state === 'closed') {
    const reopened = await issues.reopenIssue(reader, number);
    if (reopened.isErr()) return err(reopened.error);
  }
  const said = await issues.commentOnIssue(reader, number, commentBody(row, failure));
  return said.map(() => ({ number, url: row.issueUrl }));
}

async function write(
  deps: FlakyTestDeps,
  reader: FactoryRepoReader,
  row: Row,
  failure: FlakyFailure,
): Promise<Result<WrittenIssue, HostCallError>> {
  const known = await lostIssue(deps, reader, row);
  if (known.isErr()) return err(known.error);
  if (known.value) return ok(known.value);
  const commented = await commentAgain(deps, reader, row, failure);
  if (commented.isErr()) return err(commented.error);
  if (commented.value) return ok(commented.value);
  if (!deps.issues.createIssue) {
    return err({ kind: 'invalid', message: 'This host opens no issue' });
  }
  return deps.issues.createIssue(reader, { title: titleOf(row), body: issueBody(row, failure) });
}

/** Take the row's pending failure: only one server gets it. */
async function claim(row: Row, now: Date): Promise<boolean> {
  const at = now.toISOString();
  const free = new Date(now.getTime() - CLAIM_MS).toISOString();
  const taken = await db
    .update(factoryFlakyTests)
    .set({ askedAt: at, firstAskedAt: row.firstAskedAt ?? at })
    .where(
      and(
        eq(factoryFlakyTests.id, row.id),
        isNotNull(factoryFlakyTests.pending),
        or(isNull(factoryFlakyTests.askedAt), lt(factoryFlakyTests.askedAt, free)),
      ),
    )
    .returning({ id: factoryFlakyTests.id });
  return taken.length > 0;
}

/** `pending` is told, or given up on; a failure noted meanwhile stays. */
async function settle(row: Row, issue: WrittenIssue | null): Promise<void> {
  if (issue) {
    await db
      .update(factoryFlakyTests)
      .set({ issueNumber: issue.number, issueUrl: issue.url, firstAskedAt: null, askedAt: null })
      .where(eq(factoryFlakyTests.id, row.id));
  }
  await db
    .update(factoryFlakyTests)
    .set({ pending: null })
    .where(and(eq(factoryFlakyTests.id, row.id), eq(factoryFlakyTests.pending, row.pending!)));
}

async function reportOne(
  deps: FlakyTestDeps,
  reader: FactoryRepoReader,
  row: Row,
  now: Date,
): Promise<void> {
  const stored = parseStoredJson(failureSchema, row.pending!, 'factory_flaky_tests.pending');
  if (!stored.ok || now.getTime() - Date.parse(stored.value.at) > GIVE_UP_MS) {
    log.warn('Issue factory gave up on the issue of a flaky test', {
      namespace: 'factory',
      factoryId: row.factoryId,
      flakyTestId: row.id,
    });
    return settle(row, null);
  }
  if (!(await claim(row, now))) return;
  const written = await write(deps, reader, row, stored.value);
  if (written.isErr()) {
    log.warn('Issue factory could not write the issue of a flaky test', {
      namespace: 'factory',
      factoryId: row.factoryId,
      flakyTestId: row.id,
      error: written.error.message,
    });
    return;
  }
  await settle(row, written.value);
  const { number } = written.value;
  const test = oneLine(row.title, MAX_NAME);
  await deps.activities.recordServerActivity(
    {
      kind: 'factory.flaky_issue',
      userId: reader.ownerId,
      projectId: reader.projectId,
      title:
        row.issueNumber === number
          ? `Commented on issue #${number}: a test was flaky again`
          : `Opened issue #${number} for a flaky test`,
      input: { issueNumber: number, test },
      origin: 'system',
    },
    { ok: true, effects: [] },
  );
}

/** Write what `factoryId` noted of flaky tests to their issues. Never fails the factory. */
export async function reportFlakyTests(
  deps: FlakyTestDeps,
  reader: FactoryRepoReader,
  factoryId: string,
): Promise<void> {
  const now = deps.now?.() ?? new Date();
  try {
    const rows = await db
      .select()
      .from(factoryFlakyTests)
      .where(
        and(
          eq(factoryFlakyTests.factoryId, factoryId),
          eq(factoryFlakyTests.repo, reader.repo),
          isNotNull(factoryFlakyTests.pending),
        ),
      );
    for (const row of rows) await reportOne(deps, reader, row, now);
  } catch (error) {
    log.warn('Issue factory could not read its flaky tests', {
      namespace: 'factory',
      factoryId,
      error: errorMessage(error),
    });
  }
}

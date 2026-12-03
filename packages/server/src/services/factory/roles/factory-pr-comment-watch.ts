/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: application-service
 * @domain layer: application
 *
 * The comment watch of one factory (openspec factory-pr-comments): run from
 * the watcher's tick for each run whose pull request is open, with every
 * decision in the stored comments (`runs/factory-pr-comments.ts`), so a
 * restart picks up where the last tick left.
 *
 * - Recording (D3, D4): the comments written since the factory turned them on,
 *   by a person with write access or a listed bot, never the factory's own.
 *   Recorded for a run in flight too: they hold its merge.
 * - Triage (D5): for a run in `waiting_human`, a read-only agent reads every
 *   pending comment of that pull request (as a role input, never in its
 *   prompt) and answers, per comment. Started on one tick, read on a later
 *   one, as the sentinel.
 * - Replies (D6): the server posts them, from fixed templates.
 * - Changes (D7): one follow-up to the implementing thread, listing the
 *   changes as triage wrote them. When its turn completes with a new head, the
 *   comments are answered with the commit and the run is reopened (a
 *   take-over); without a new head, or when the thread fails, they fail and
 *   the member is told.
 */

import { errorMessage } from '@funny/shared/errors';

import { log } from '../../../lib/logger.js';
import { metric } from '../../../lib/telemetry.js';
import {
  factoryRunBranch,
  MAX_PR_COMMENT_TRIAGES,
  type FactoryRunView,
  type PrCommentRecord,
} from '../runs/index.js';
import {
  changedReply,
  changesFollowUp,
  commentsMarkdown,
  countedComments,
  limitReply,
  MAX_CHANGE,
  MAX_PR_COMMENT_ROUNDS,
  MAX_TRIAGE_BATCH,
  planAnswer,
  PR_COMMENT_CHANGE_TIMEOUT_MS,
  PR_COMMENT_TRIAGE_TIMEOUT_MS,
  replyBody,
  TRIAGE_READ,
  triageOrder,
  triagePrompt,
  type PrCommentDeps,
  type PrCommentFactory,
  type PrCommentTriageResult,
  type ThreadTurn,
} from './factory-pr-comments.js';

const TERMINAL_TURN = new Set(['completed', 'failed', 'stopped', 'interrupted']);

/** What a log line of the watch carries besides its message. */
type LogFields = Record<string, string | number | null | undefined>;

/** Everything one tick of the watch acts with. */
interface WatchContext {
  deps: PrCommentDeps;
  factory: PrCommentFactory;
  repo: string;
  now(): number;
  count(event: string): void;
  warn(message: string, fields: LogFields): void;
}

type PlannedChange = { record: PrCommentRecord; item: PrCommentTriageResult['comments'][number] };

/** Tell the member; a failed notification is logged. */
async function tell(ctx: WatchContext, run: FactoryRunView, body: string): Promise<void> {
  const { deps, factory } = ctx;
  await Promise.resolve(
    deps.notify(factory.userId, {
      title: `#${run.issueNumber ?? ''} pull request comments`,
      body: body.length > 200 ? `${body.slice(0, 199)}…` : body,
      url: `/projects/${factory.projectId}`,
      tag: `factory-pr-comments-${run.id}`,
    }),
  ).catch((cause: unknown) => {
    ctx.warn('Issue factory could not send a pull request comments notification', {
      runId: run.id,
      error: errorMessage(cause),
    });
  });
}

/** Post `body` as the answer to `comment`; a refusal is logged, never retried. */
async function reply(
  ctx: WatchContext,
  prNumber: number,
  comment: PrCommentRecord,
  body: string,
): Promise<void> {
  const { github } = ctx.deps;
  const posted =
    comment.kind === 'review_comment'
      ? await github.replyInline(prNumber, comment.githubId, body)
      : await github.comment(
          prNumber,
          `> ${comment.author} wrote ([comment](${comment.url})):\n\n${body}`,
        );
  if (posted.isErr()) {
    ctx.warn('Issue factory could not reply to a pull request comment', {
      prNumber,
      commentId: comment.id,
      error: posted.error,
    });
  }
}

/** Record what was written on the pull request since the last tick. */
async function recordNew(ctx: WatchContext, run: FactoryRunView, prNumber: number): Promise<void> {
  const { deps, factory } = ctx;
  if (!factory.prCommentsSince) return;
  const list = await deps.github.list(prNumber);
  if (list.isErr()) {
    ctx.warn('Issue factory could not read the comments of a pull request', {
      runId: run.id,
      prNumber,
      error: list.error,
    });
    return;
  }
  const counted = await countedComments(list.value, factory, deps.github.canWrite);
  const recorded = await deps.comments.record(run, counted);
  if (recorded.isOk() && recorded.value > 0) {
    ctx.count('recorded');
    log.info('Issue factory recorded pull request comments', {
      namespace: 'factory',
      runId: run.id,
      prNumber,
      count: recorded.value,
    });
  }
}

/** Start a triage of the run's pending comments. */
async function startTriage(
  ctx: WatchContext,
  run: FactoryRunView,
  prNumber: number,
  pending: PrCommentRecord[],
  round: number,
): Promise<void> {
  const { deps, factory } = ctx;
  if (run.issueNumber === null) return;
  const batch = triageOrder(pending).slice(0, MAX_TRIAGE_BATCH);
  const base = await deps.worktreeBase();
  if ('error' in base) {
    ctx.warn('Issue factory could not start a comment triage', {
      runId: run.id,
      error: base.error,
    });
    return;
  }
  const head = await deps.github.head(prNumber);
  const started = await deps.roles.start(
    {
      subject: {
        role: 'comments',
        issueNumber: run.issueNumber,
        issueTitle: run.issueTitle ?? '',
        prNumber,
        round,
      },
      scope: { projectId: factory.projectId, mode: deps.mode },
      base,
      prompt: triagePrompt({
        repo: ctx.repo,
        issueNumber: run.issueNumber,
        prNumber,
        branch: factoryRunBranch(run),
        headSha: head.isOk() ? head.value : null,
        contract: run.triage?.contract ?? null,
        count: batch.length,
      }),
      roleInputs: { 'pr-comments.md': commentsMarkdown(prNumber, batch) },
    },
    // A thread of this round started before (a restart between start and record) is adopted.
    batch[0]?.createdAt,
  );
  if (started.isErr()) {
    ctx.warn('Issue factory could not start a comment triage', {
      runId: run.id,
      error: started.error,
    });
    return;
  }
  const attempts = new Map(batch.map((record) => [record.id, record.triageAttempts]));
  await deps.comments.startTriage(
    batch.map((record) => record.id),
    started.value,
    attempts,
  );
  ctx.count('triage_started');
}

/** A triage that gave nothing: its comments go back to pending, or fail after their attempts. */
async function failAttempt(
  ctx: WatchContext,
  run: FactoryRunView,
  triaging: PrCommentRecord[],
  reason: string,
): Promise<void> {
  const { comments } = ctx.deps;
  const spent = triaging.filter((record) => record.triageAttempts >= MAX_PR_COMMENT_TRIAGES);
  const again = triaging.filter((record) => record.triageAttempts < MAX_PR_COMMENT_TRIAGES);
  await comments.retryTriage(
    again.map((record) => record.id),
    reason,
  );
  if (spent.length === 0) return;
  await comments.failed(
    spent.map((record) => record.id),
    reason,
  );
  ctx.count('triage_failed');
  await tell(
    ctx,
    run,
    `The factory could not triage ${spent.length} comment(s) on its pull request: ${reason}`,
  );
}

/** Answer the comments that need no change: a reply, or nothing for `no_action`. */
async function answerOthers(
  ctx: WatchContext,
  prNumber: number,
  items: readonly PlannedChange[],
): Promise<void> {
  for (const { record, item } of items) {
    if (item.decision !== 'no_action') {
      await reply(ctx, prNumber, record, replyBody(item.decision, item.reply ?? ''));
    }
    await ctx.deps.comments.answered(record.id, item.decision, item.reply ?? null);
  }
}

/** The run used its rounds: each change is answered that a person must take over. */
async function answerOverLimit(
  ctx: WatchContext,
  run: FactoryRunView,
  prNumber: number,
  changes: readonly PlannedChange[],
  used: number,
): Promise<void> {
  for (const { record, item } of changes) {
    await reply(ctx, prNumber, record, limitReply(used));
    await ctx.deps.comments.answered(record.id, 'change', item.reply ?? null);
  }
  ctx.count('rounds_spent');
  await tell(ctx, run, 'Reviewers asked for more changes, and the factory has used its rounds.');
}

/** Act on a valid triage answer: replies, and the changes sent to the implementer. */
async function conclude(
  ctx: WatchContext,
  run: FactoryRunView,
  prNumber: number,
  triaging: PrCommentRecord[],
  result: PrCommentTriageResult,
): Promise<void> {
  const plan = planAnswer(triaging, result);
  if (!plan.ok) return failAttempt(ctx, run, triaging, plan.reason);
  const rounds = await ctx.deps.comments.roundsOf(run.id);
  const used = rounds.isOk() ? rounds.value : MAX_PR_COMMENT_ROUNDS;
  const isChange = (planned: PlannedChange) => planned.item.decision === 'change';
  await answerOthers(
    ctx,
    prNumber,
    plan.items.filter((planned) => !isChange(planned)),
  );
  const changes = plan.items.filter(isChange);
  if (changes.length === 0) return;
  if (used >= MAX_PR_COMMENT_ROUNDS) return answerOverLimit(ctx, run, prNumber, changes, used);
  await sendChanges(ctx, run, prNumber, changes, used + 1);
}

/** Send the changes to the implementing thread; they are `addressing` from then on. */
async function sendChanges(
  ctx: WatchContext,
  run: FactoryRunView,
  prNumber: number,
  changes: PlannedChange[],
  round: number,
): Promise<void> {
  const { deps } = ctx;
  const ids = changes.map(({ record }) => record.id);
  const implementer = run.threadIds[0];
  if (!implementer || run.issueNumber === null) {
    await deps.comments.failed(ids, 'the run has no implementing thread');
    return tell(ctx, run, 'Reviewers asked for changes, but the run has no implementing thread.');
  }
  const head = await deps.github.head(prNumber);
  const sentAt = new Date(ctx.now()).toISOString();
  const sent = await deps.implementer.send(
    implementer,
    changesFollowUp({
      repo: ctx.repo,
      issueNumber: run.issueNumber,
      branch: factoryRunBranch(run),
      changes: changes.map(({ record, item }) => ({
        change: item.change ?? '',
        path: record.path,
        line: record.line,
      })),
    }),
  );
  if (sent.isErr()) {
    await deps.comments.failed(ids, `the implementer could not take the changes: ${sent.error}`);
    return tell(
      ctx,
      run,
      `Reviewers asked for changes, but the implementer could not take them: ${sent.error}`,
    );
  }
  for (const { record, item } of changes) {
    await reply(ctx, prNumber, record, replyBody('change', item.reply ?? ''));
    await deps.comments.addressing(record.id, {
      change: (item.change ?? '').slice(0, MAX_CHANGE),
      round,
      sentAt,
      sentFromSha: head.isOk() ? head.value : null,
    });
  }
  ctx.count('changes_sent');
  log.info('Issue factory sent pull request comments to the implementer', {
    namespace: 'factory',
    runId: run.id,
    prNumber,
    round,
    changes: changes.length,
  });
}

/** Why a triage thread that ended gave nothing to act on. */
function unansweredWhy(
  poll:
    | { kind: 'missing' }
    | { kind: 'ended'; status: string }
    | { kind: 'no-answer'; reason: string },
): string {
  switch (poll.kind) {
    case 'missing':
      return "the comment triage's thread is missing";
    case 'ended':
      return `the comment triage's thread ended ${poll.status}`;
    case 'no-answer':
      return `the comment triage gave no result: ${poll.reason}`;
  }
}

/** Look at the triage the run started: act on its answer, or count a failed attempt. */
async function collectTriage(
  ctx: WatchContext,
  run: FactoryRunView,
  prNumber: number,
  triaging: PrCommentRecord[],
): Promise<void> {
  const { roles } = ctx.deps;
  const threadId = triaging[0]?.triageThreadId;
  if (!threadId) return failAttempt(ctx, run, triaging, 'the comment triage has no thread');
  const poll = await roles.poll(threadId, TRIAGE_READ);
  if (poll.kind === 'running') {
    const started = Date.parse(triaging[0]?.triageStartedAt ?? '');
    if (Number.isFinite(started) && ctx.now() - started > PR_COMMENT_TRIAGE_TIMEOUT_MS) {
      await roles.abandon(threadId);
      await failAttempt(ctx, run, triaging, 'the comment triage did not answer in time');
    }
    return;
  }
  if (poll.kind === 'answer') await conclude(ctx, run, prNumber, triaging, poll.value);
  else await failAttempt(ctx, run, triaging, unansweredWhy(poll));
  // Its answer is read (or given up on): its checkout is freed.
  await roles.release(threadId);
}

/** Why the changes sent cannot be waited on any more, or null while the implementer works. */
function changesStalled(ctx: WatchContext, status: string | null, sentAt: string): string | null {
  if (status === null) return 'the implementing thread is gone';
  if (ctx.now() - Date.parse(sentAt) > PR_COMMENT_CHANGE_TIMEOUT_MS) {
    return 'the implementer did not finish the changes in time';
  }
  return null;
}

/** Whether the implementer's turn ended after the changes were sent to it. */
const turnEndedSince = (turn: ThreadTurn, sentAt: string): boolean =>
  turn.status !== null &&
  TERMINAL_TURN.has(turn.status) &&
  turn.completedAt !== null &&
  turn.completedAt >= sentAt;

/** Why the implementer's turn on the changes leaves them unmade; null when they reached GitHub. */
async function changesOutcome(
  ctx: WatchContext,
  turn: ThreadTurn,
  sentAt: string,
): Promise<{ kind: 'wait' } | { kind: 'failed'; why: string } | { kind: 'done' }> {
  if (!turnEndedSince(turn, sentAt)) {
    const stalled = changesStalled(ctx, turn.status, sentAt);
    return stalled ? { kind: 'failed', why: stalled } : { kind: 'wait' };
  }
  if (turn.status !== 'completed') {
    return { kind: 'failed', why: `the implementing thread ended ${turn.status}` };
  }
  return { kind: 'done' };
}

/** Look at the implementer's turn on the changes sent: reopen the run, or fail them. */
async function collectChanges(
  ctx: WatchContext,
  run: FactoryRunView,
  prNumber: number,
  addressing: PrCommentRecord[],
): Promise<void> {
  const { deps } = ctx;
  const ids = addressing.map((record) => record.id);
  const implementer = run.threadIds[0];
  if (!implementer) {
    await deps.comments.failed(ids, 'the run has no implementing thread');
    return;
  }
  const outcome = await changesOutcome(
    ctx,
    await deps.implementer.turn(implementer),
    addressing[0]?.sentAt ?? '',
  );
  if (outcome.kind === 'wait') return;
  if (outcome.kind === 'failed') {
    await deps.comments.failed(ids, outcome.why);
    return tell(ctx, run, `The reviewers' changes were not made: ${outcome.why}.`);
  }
  const head = await deps.github.head(prNumber);
  if (head.isErr()) return; // Looked at again next tick.
  if (head.value === addressing[0]?.sentFromSha) {
    await deps.comments.failed(ids, 'the implementer pushed no new commit');
    ctx.count('changes_not_pushed');
    return tell(
      ctx,
      run,
      "The implementer finished the reviewers' changes without pushing a commit.",
    );
  }
  await reopenOnNewHead(ctx, run, prNumber, addressing, head.value);
}

/** The changes are on `sha`: answer each comment with it and put the run back in flight. */
async function reopenOnNewHead(
  ctx: WatchContext,
  run: FactoryRunView,
  prNumber: number,
  addressing: PrCommentRecord[],
  sha: string,
): Promise<void> {
  const moved = await ctx.deps.comments.addressed(
    addressing.map((record) => record.id),
    sha,
  );
  if (moved.isErr() || moved.value === 0) return;
  for (const record of addressing) {
    await reply(ctx, prNumber, record, changedReply(sha, record.change));
  }
  const reopened = await ctx.deps.reopen(run);
  ctx.count(reopened ? 'run_reopened' : 'reopen_refused');
  log.info(
    reopened
      ? 'Issue factory run goes on after the changes its pull request comments asked for'
      : 'Issue factory could not reopen a run after its pull request comments: it waits for a person',
    { namespace: 'factory', runId: run.id, prNumber, headSha: sha },
  );
}

/** One tick of a run waiting for a person: move its comments one step on. */
async function advance(ctx: WatchContext, run: FactoryRunView, prNumber: number): Promise<void> {
  const all = await ctx.deps.comments.ofRun(run.id);
  if (all.isErr()) return;
  const inState = (state: PrCommentRecord['state']) =>
    all.value.filter((record) => record.state === state);
  const addressing = inState('addressing');
  if (addressing.length > 0) return collectChanges(ctx, run, prNumber, addressing);
  const triaging = inState('triaging');
  if (triaging.length > 0) return collectTriage(ctx, run, prNumber, triaging);
  const pending = inState('pending');
  if (pending.length === 0) return;
  // Each triage thread is a round: a new one is never titled like one before it.
  const rounds = new Set(all.value.flatMap((record) => record.triageThreadId ?? []));
  await startTriage(ctx, run, prNumber, pending, rounds.size + 1);
}

export function createPrCommentWatch(deps: PrCommentDeps, factory: PrCommentFactory, repo: string) {
  const ctx: WatchContext = {
    deps,
    factory,
    repo,
    now: deps.now ?? Date.now,
    count: (event) =>
      metric('factory.pr_comment_event', 1, { type: 'sum', attributes: { event, repo } }),
    warn: (message, fields) =>
      log.warn(message, { namespace: 'factory', factoryId: factory.id, repo, ...fields }),
  };

  return {
    /**
     * One tick of a run whose pull request is open: record what is new and,
     * for a run waiting for a person, move its comments one step on.
     */
    async watch(run: FactoryRunView, prNumber: number): Promise<void> {
      await recordNew(ctx, run, prNumber);
      if (run.state === 'waiting_human') await advance(ctx, run, prNumber);
    },

    /** The run's pull request was merged or closed: its comments not acted on are dropped. */
    async drop(run: Pick<FactoryRunView, 'id'>): Promise<void> {
      const all = await deps.comments.ofRun(run.id);
      if (all.isErr()) return;
      const open = all.value.filter(
        (record) => record.state === 'pending' || record.state === 'triaging',
      );
      if (open.length > 0) await deps.comments.dropped(open.map((record) => record.id));
    },
  };
}

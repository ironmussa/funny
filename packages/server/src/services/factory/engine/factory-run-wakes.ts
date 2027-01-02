/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * The run wake (openspec project-orchestrator-tools, D7): a thread subscribes
 * to its owner's factory runs with `funny_factory_subscribe`, and the
 * watcher's `run wakes` phase wakes it with what happened to them. A wake is
 * delivered only to an idle thread, as one follow-up per tick that lists
 * every event since the last one, on the owner's own runner, saved with the
 * `factory` author. It is claimed before it is sent, so it is delivered once
 * across server processes; a failed delivery puts the claim back, unless no
 * later one can matter (`undeliverable`). The phase
 * also releases finding claims that never got their issue's number.
 */
import { errorMessage } from '@funny/shared/errors';
import { eq } from 'drizzle-orm';
import { errAsync, okAsync, type Result, ResultAsync } from 'neverthrow';

import { db } from '../../../db/index.js';
import { threads } from '../../../db/schema.js';
import { log } from '../../../lib/logger.js';
import { metric } from '../../../lib/telemetry.js';
import { deliverClaimedWake, postServerWake, type WakeFailure } from '../../server-wakes.js';
import { createFactoryGatesRepository } from '../gates/index.js';
import {
  createFactoryRunsRepository,
  createFindingsRepository,
  createRunWakesRepository,
  type FactoryRunView,
  type RunWakeSubscription,
  type RunWakesRepository,
} from '../runs/index.js';
import { createFactorySettingsService } from '../settings/index.js';
import {
  factoryToolAccess,
  loadThreadRow,
  type FactoryToolError,
  type FactoryToolRequest,
  type ToolThread,
} from './factory-agent-tools.js';
import { readRunWakeEvents, runStateKey, wakeText } from './factory-run-wake-events.js';
import type { FactoryWatcherContext } from './factory-watcher-state.js';

/** Wakes a subscription gives when the agent names none, and the most it may ask for. */
const DEFAULT_WAKES = 50;
const MAX_WAKES = 200;
/** A subscription's lifetime when the agent names none, and the longest it may ask for. */
const DEFAULT_HOURS = 24;
const MAX_HOURS = 7 * 24;
/** Runs one subscription may name. */
const MAX_NAMED_RUNS = 50;
/** A finding claim older than this never got its issue's number: it goes back to open. */
const STALE_CLAIM_MS = 10 * 60_000;
const HOUR_MS = 60 * 60_000;

/** Thread statuses a wake waits through: the agent is working or waits on a question. */
const BUSY = new Set(['running', 'waiting', 'pending']);

export interface RunWakeDeps {
  wakes: RunWakesRepository;
  runs: (factoryId: string) => ResultAsync<FactoryRunView[], { message: string }>;
  gates: (
    runId: string,
  ) => ResultAsync<Array<{ runId: string; stepId: string; openedAt: string }>, { message: string }>;
  findings: (
    factoryId: string,
    since: string,
  ) => ResultAsync<
    Array<{ id: string; runId: string; kind: string; createdAt: string }>,
    { message: string }
  >;
  /** The thread's stored status and whether it is archived, or null when it is gone. */
  threadState: (threadId: string) => Promise<{ status: string; archived: boolean } | null>;
  /** Sends the wake to the thread on its owner's runner. */
  deliver: (
    userId: string,
    threadId: string,
    content: string,
  ) => Promise<Result<void, WakeFailure>>;
  releaseStaleClaims: (before: string) => Promise<number>;
  now?: () => number;
}

/** What one factory's wake phase did, for its log line and its tests. */
export interface RunWakeReport {
  delivered: number;
  waited: number;
  ended: number;
  failed: number;
}

/**
 * Why a wake that failed is not tried again, or null when the next tick tries.
 * A runner that is offline comes back; a removed worktree does not, and a
 * subscription past its lifetime has no later wake to wait for. Without this,
 * one such thread was refused every minute for as long as the server ran.
 */
function undeliverable(code: string | undefined, expired: boolean): string | null {
  if (code === 'worktree-missing') return code;
  return expired ? 'expired' : null;
}

/** Counts and logs a wake that failed: its subscription ended for `endReason`, or it is tried again. */
function reportFailedWake(
  report: RunWakeReport,
  threadId: string,
  error: string,
  endReason: string | null,
): void {
  if (endReason) {
    report.ended++;
    log.warn('Issue factory run wake subscription ended without its wake', {
      namespace: 'factory',
      threadId,
      reason: endReason,
      error,
    });
    return;
  }
  report.failed++;
  log.warn('Issue factory run wake was not delivered', { namespace: 'factory', threadId, error });
}

async function wakeOne(
  deps: RunWakeDeps,
  sub: RunWakeSubscription,
  runs: FactoryRunView[],
  now: number,
  report: RunWakeReport,
): Promise<void> {
  const thread = await deps.threadState(sub.threadId);
  if (!thread || thread.archived) {
    await deps.wakes.end(sub.threadId);
    report.ended++;
    return;
  }
  const covered = sub.runIds ? runs.filter((run) => sub.runIds?.includes(run.id)) : runs;
  // A gate opens only on a run that has not ended.
  const live = covered.filter((run) => !runStateKey(run.state).startsWith('ended:'));
  const gates = (
    await ResultAsync.combine(live.map((run) => deps.gates(run.id))).unwrapOr([])
  ).flat();
  const findings = (await deps.findings(sub.factoryId, sub.cursor)).unwrapOr([]);
  const reading = readRunWakeEvents({
    runs: covered,
    runIds: sub.runIds,
    seen: sub.seen,
    cursor: sub.cursor,
    gates,
    findings,
  });
  const expired = sub.expiresAt <= new Date(now).toISOString();
  const version = { cursor: sub.cursor, wakesLeft: sub.wakesLeft };
  if (reading.events.length === 0 && !expired) {
    // Nothing to say: remember what the runs are now, so a later change is seen.
    if (JSON.stringify(reading.seen) !== JSON.stringify(sub.seen)) {
      await deps.wakes.claim(sub.threadId, version, { ...version, seen: reading.seen });
    }
    return;
  }
  if (BUSY.has(thread.status)) {
    // The events stay after the cursor: they arrive together after the turn.
    report.waited++;
    return;
  }
  const wakesLeft = sub.wakesLeft - 1;
  const ending = expired ? 'expired' : wakesLeft <= 0 ? 'last-wake' : null;
  const claimed = { cursor: reading.cursor, wakesLeft, seen: reading.seen };
  const outcome = await deliverClaimedWake({
    claim: () =>
      deps.wakes.claim(sub.threadId, version, claimed).map((won) => (won ? claimed : null)),
    send: () => deps.deliver(sub.userId, sub.threadId, wakeText(reading.events, wakesLeft, ending)),
    // The next tick tries again with the same events, unless no later one can matter.
    putBack: (_claim, error) =>
      undeliverable(error.code, expired)
        ? deps.wakes.end(sub.threadId, claimed)
        : deps.wakes.unclaim(sub.threadId, claimed, { ...version, seen: sub.seen }),
  });
  if (outcome.kind === 'lost') return;
  if (outcome.kind === 'failed') {
    const { message, code } = outcome.error;
    reportFailedWake(report, sub.threadId, message, undeliverable(code, expired));
    return;
  }
  report.delivered++;
  metric('factory.run_wake.delivered', 1, {
    unit: '1',
    attributes: { events: String(reading.events.length) },
  });
  if (ending) {
    await deps.wakes.end(sub.threadId, claimed);
    report.ended++;
  }
}

/** One factory's run wake phase for this tick. Never throws, and never acts on a run. */
export async function wakeSubscribedThreads(
  deps: RunWakeDeps,
  factoryId: string,
): Promise<RunWakeReport> {
  const now = (deps.now ?? Date.now)();
  const report: RunWakeReport = { delivered: 0, waited: 0, ended: 0, failed: 0 };
  try {
    await deps.releaseStaleClaims(new Date(now - STALE_CLAIM_MS).toISOString());
    const subscriptions = (await deps.wakes.forFactory(factoryId)).unwrapOr([]);
    if (subscriptions.length === 0) return report;
    const runs = (await deps.runs(factoryId)).unwrapOr([]);
    for (const sub of subscriptions) await wakeOne(deps, sub, runs, now, report);
    if (report.delivered + report.ended + report.failed > 0) {
      log.info('Issue factory woke subscribed threads', {
        namespace: 'factory',
        factoryId,
        ...report,
      });
    }
  } catch (cause) {
    log.warn('Issue factory run wake phase failed', {
      namespace: 'factory',
      factoryId,
      error: errorMessage(cause),
    });
  }
  return report;
}

/** The production reads and writes of the wake phase, given how a follow-up is sent. */
function liveRunWakeDeps(
  deliver: RunWakeDeps['deliver'],
  threadState: RunWakeDeps['threadState'],
): RunWakeDeps {
  const runs = createFactoryRunsRepository();
  const gates = createFactoryGatesRepository();
  const findings = createFindingsRepository();
  return {
    wakes: createRunWakesRepository(),
    runs: (factoryId) => runs.list(factoryId),
    gates: (runId) =>
      gates
        .listForRun(runId)
        .map((list) =>
          list.map((gate) => ({ runId: gate.runId, stepId: gate.stepId, openedAt: gate.openedAt })),
        ),
    findings: (factoryId, since) =>
      findings
        .createdSince(factoryId, since)
        .map((list) =>
          list.map((f) => ({ id: f.id, runId: f.runId, kind: f.kind, createdAt: f.createdAt })),
        ),
    threadState,
    deliver,
    releaseStaleClaims: async (before) => (await findings.releaseStale(before)).unwrapOr(0),
  };
}

/**
 * Wakes for one factory's subscribed threads, on their owner's runner: a part of
 * the watcher's tick, and between ticks what a change of a run starts.
 */
export async function wakeSubscribedThreadsOf(
  w: Pick<FactoryWatcherContext, 'deps'>,
  factoryId: string,
): Promise<RunWakeReport> {
  const ports = w.deps.ports;
  return wakeSubscribedThreads(
    liveRunWakeDeps(
      (userId, threadId, content) =>
        postServerWake(ports, { userId, threadId, content, source: 'factory' }),
      async (threadId) => {
        const [row] = await db
          .select({ status: threads.status, archived: threads.archived })
          .from(threads)
          .where(eq(threads.id, threadId));
        return row ? { status: row.status, archived: Boolean(row.archived) } : null;
      },
    ),
    factoryId,
  );
}

// ── Subscribing (funny_factory_subscribe / _unsubscribe) ─────────────────

export interface SubscribeInput {
  runIds?: string[];
  hours?: number;
  wakes?: number;
}

/** What subscribing answers: the subscription, and the covered runs that already wait. */
export interface SubscribeAnswer {
  runs: 'all' | string[];
  wakes: number;
  expiresAt: string;
  alreadyWaiting: Array<{ runId: string; issueNumber: number | null; state: string }>;
}

export interface RunWakeToolsDeps {
  loadThread: (threadId: string) => Promise<ToolThread | null>;
  hasSteerShare: (threadId: string) => Promise<boolean>;
  sandboxThreadOfRunner: (runnerId: string) => Promise<string | null>;
  factoryId: (userId: string, projectId: string) => ResultAsync<string | null, { message: string }>;
  runs: (
    factoryId: string,
  ) => ResultAsync<
    Array<Pick<FactoryRunView, 'id' | 'issueNumber' | 'state'>>,
    { message: string }
  >;
  wakes: Pick<RunWakesRepository, 'subscribe' | 'end'>;
  now?: () => number;
}

const refused = (message: string): FactoryToolError => ({ kind: 'refused', message });
const storage = (error: { message: string }): FactoryToolError => ({
  kind: 'storage',
  message: error.message,
});

export function createRunWakeTools(deps: RunWakeToolsDeps) {
  const admitted = (request: FactoryToolRequest) =>
    ResultAsync.fromPromise(
      Promise.all([
        deps.loadThread(request.threadId),
        deps.sandboxThreadOfRunner(request.runnerId),
        deps.hasSteerShare(request.threadId),
      ]),
      (error) => storage(error instanceof Error ? error : new Error(String(error))),
    ).andThen(([thread, boundThread, steerShared]) => {
      // Who may list the owner's runs may follow them.
      const denied = factoryToolAccess(thread, 'list', {
        runnerOwnerId: request.runnerOwnerId,
        sandboxRunner: boundThread !== null,
        steerShared,
      });
      if (denied || !thread?.projectId) {
        return errAsync<{ userId: string; projectId: string }, FactoryToolError>(
          refused(denied ?? 'The factory tools need a thread in a project.'),
        );
      }
      return okAsync({ userId: thread.userId, projectId: thread.projectId });
    });

  return {
    subscribe(
      request: FactoryToolRequest,
      input: SubscribeInput,
    ): ResultAsync<SubscribeAnswer, FactoryToolError> {
      const wakes = input.wakes ?? DEFAULT_WAKES;
      const hours = input.hours ?? DEFAULT_HOURS;
      if (!Number.isInteger(wakes) || wakes < 1 || wakes > MAX_WAKES) {
        return errAsync(refused(`wakes must be a whole number from 1 to ${MAX_WAKES}.`));
      }
      if (!(hours > 0) || hours > MAX_HOURS) {
        return errAsync(refused(`hours must be more than 0 and at most ${MAX_HOURS}.`));
      }
      if (input.runIds && input.runIds.length > MAX_NAMED_RUNS) {
        return errAsync(refused(`At most ${MAX_NAMED_RUNS} runs; omit runIds to follow all.`));
      }
      return admitted(request).andThen(({ userId, projectId }) =>
        deps
          .factoryId(userId, projectId)
          .mapErr(storage)
          .andThen((factoryId) =>
            factoryId
              ? okAsync(factoryId)
              : errAsync<string, FactoryToolError>({
                  kind: 'not-found',
                  message:
                    "The thread's owner has no issue factory in this project. Set it up on the factory board first.",
                }),
          )
          .andThen((factoryId) =>
            deps
              .runs(factoryId)
              .mapErr(storage)
              .andThen((runs) => {
                const named = input.runIds ? new Set(input.runIds) : null;
                const unknown = input.runIds?.filter((id) => !runs.some((run) => run.id === id));
                if (unknown && unknown.length > 0) {
                  return errAsync<SubscribeAnswer, FactoryToolError>({
                    kind: 'not-found',
                    message: `Not runs of the owner's factory in this project: ${unknown.join(', ')}.`,
                  });
                }
                const covered = named ? runs.filter((run) => named.has(run.id)) : runs;
                const now = (deps.now ?? Date.now)();
                const seen = Object.fromEntries(
                  covered.map((run) => [run.id, runStateKey(run.state)]),
                );
                const expiresAt = new Date(now + hours * HOUR_MS).toISOString();
                return deps.wakes
                  .subscribe({
                    threadId: request.threadId,
                    userId,
                    projectId,
                    factoryId,
                    runIds: input.runIds ?? null,
                    cursor: new Date(now).toISOString(),
                    seen,
                    wakesLeft: wakes,
                    expiresAt,
                  })
                  .mapErr(storage)
                  .map((): SubscribeAnswer => ({
                    runs: input.runIds ?? 'all',
                    wakes,
                    expiresAt,
                    // Already waiting: no wake will say so, since it is not new.
                    alreadyWaiting: covered
                      .filter((run) => runStateKey(run.state).startsWith('waits:'))
                      .map((run) => ({
                        runId: run.id,
                        issueNumber: run.issueNumber,
                        state: run.state,
                      })),
                  }));
              }),
          ),
      );
    },

    unsubscribe(request: FactoryToolRequest): ResultAsync<{ ended: boolean }, FactoryToolError> {
      return admitted(request).andThen(() =>
        deps.wakes
          .end(request.threadId)
          .mapErr(storage)
          .map((ended) => ({ ended })),
      );
    },
  };
}

let liveTools: ReturnType<typeof createRunWakeTools> | null = null;

/** The production wiring of the subscribe tools. */
export async function liveRunWakeTools() {
  if (liveTools) return liveTools;
  const { sandboxThreadOfRunner } = await import('../../runner-scope.js');
  const { lineHasSteerShare } = await import('../../thread-lineage.js');
  const settings = createFactorySettingsService();
  const runs = createFactoryRunsRepository();
  liveTools = createRunWakeTools({
    loadThread: loadThreadRow,
    hasSteerShare: lineHasSteerShare,
    sandboxThreadOfRunner,
    factoryId: (userId, projectId) => settings.factoryId(userId, projectId),
    runs: (factoryId) => runs.list(factoryId),
    wakes: createRunWakesRepository(),
  });
  return liveTools;
}

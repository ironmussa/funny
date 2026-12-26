/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: application
 *
 * The agent steps of the factory's `ActionProvider`: the thread each one
 * runs on (recorded, continued, adopted after an interruption, or new) and a
 * flow's `run_command` in the run's checkout.
 */

import { canEnforceNetworkPolicy } from '@funny/core/agents';
import type { FactoryStageEnvironment } from '@funny/shared/contracts/factory-definition';
import type { ActionResult, RunCommandOpts, SpawnAgentOpts } from '@funny/workflows/compiler';
import { okAsync } from 'neverthrow';

import { log } from '../../../../lib/logger.js';
import { resolveStepOptions, type ResolvedStepOptions } from '../../flow/index.js';
import { runStepOnRunner } from '../../runner-jobs/index.js';
import { factoryRunLabel } from '../../runs/index.js';
import type { createStacking } from '../factory-stacking.js';
import type { StepCapabilities, WorktreePreparation } from '../factory-step-capabilities/index.js';
import type { ThreadOutcome, WaitAfter } from '../factory-thread-waits.js';
import type { ActionCore } from './core.js';
import { isHeld, prepareHeldThread, PREPARING } from './preparing.js';
import {
  CLOCK_SLACK_MS,
  DEFAULT_STEP_TIMEOUT_MS,
  noCheckpoint,
  outcomeResult,
  firstPrompted,
  prompted,
  refused,
  STEP_CHECKPOINT,
  stepAgentBody,
  type Checkpoint,
  type FactoryContinuation,
  type StepCheckpoint,
  type StepThread,
  type FactoryLaunchBody,
} from './shared.js';

/** Where a worktree run's branch starts, or why the step cannot start. */
export type WorktreeBase = { baseBranch?: string; baseFromRemote?: boolean } | { error: string };

/** The capabilities the agent steps take (openspec factory-step-capabilities, D3). */
export type ThreadCapabilities = Pick<StepCapabilities, 'record' | 'threads' | 'pullRequest'>;

/** What the agent steps read of the rest of the provider. */
interface StepThreadLinks {
  stacking: Pick<ReturnType<typeof createStacking>, 'base' | 'onBlocker'>;
}

/** What the runner's agent says when it could not resume a thread's session (`orchestrator.ts`). */
const SESSION_LOST = /Session resume failed/i;

/**
 * What the step's stage allows its agent, or why its provider cannot be held
 * to that. A retry's fix step (`<node>.before_retry`) has its node's stage.
 * Undefined when the factory names no stage for the step: a thread it continues
 * keeps the limits it has, since the same session holds what an earlier step
 * was given. A step on its own read-only thread has neither secrets nor network
 * whatever a stage says.
 */
function stageEnvironmentOf(
  stages: ActionCore['flow']['stages'],
  options: ResolvedStepOptions,
): { environment?: FactoryStageEnvironment } | { error: string } {
  if (!stages || options.thread === 'new') return {};
  const node = options.stepId.replace(/\.(before_retry|on_reject)$/, '');
  const environment = stages[options.stepId] ?? stages[node];
  if (environment?.network) {
    const support = canEnforceNetworkPolicy(options.provider, environment.network);
    if (!support.ok) return { error: support.reason };
  }
  return { environment };
}

/**
 * A step of a factory whose stages declare `network.allow`: the hosts the sandbox refused
 * its commands are recorded on its step options (the run shows them), and a
 * failed step's error names them, since the refusal is often why it failed.
 */
async function withRefusedHosts(
  deps: {
    threads: Pick<ThreadCapabilities['threads'], 'refusedHosts'>;
    record: Pick<ThreadCapabilities['record'], 'noteRefusedHosts'>;
    stages: ActionCore['flow']['stages'];
    runId: string;
  },
  result: ActionResult,
  step: { stepId: string; threadId: string; since: string },
): Promise<ActionResult> {
  const read = deps.threads.refusedHosts;
  // Any of them: a step the file does not name keeps the limits of the one before.
  const limited = Object.values(deps.stages ?? {}).some((stage) => stage.network);
  if (!limited || !read) return result;
  const hosts = await read(step.threadId, step.since);
  if (hosts.length === 0) return result;
  await deps.record.noteRefusedHosts(step.stepId, step.threadId, hosts);
  log.info('Issue factory step had connections refused by its network policy', {
    namespace: 'factory',
    runId: deps.runId,
    step: step.stepId,
    hosts,
  });
  if (result.ok) return result;
  return {
    ...result,
    error: `${result.error ?? 'The step failed.'} The sandbox refused connections to ${hosts.join(', ')} (not in the stage's network.allow).`,
  };
}

/** What the held implement thread of a preparing run uses of its step. */
interface HeldThreadDeps {
  threads: ThreadCapabilities['threads'];
  record: ThreadCapabilities['record'];
  threadIds: string[];
  signal: AbortSignal;
  recordThread: (threadId: string) => Promise<string>;
  followUp: (
    continuation: FactoryContinuation,
    first: string,
    opts: SpawnAgentOpts,
    options: ResolvedStepOptions,
    checkpoint?: Checkpoint,
    /** The thread's first message (a held thread): the findings instruction goes with it. */
    starts?: boolean,
  ) => Promise<StepThread | ActionResult>;
}

/**
 * A preparing run's held implement thread (openspec worktree-setup-queue, D9):
 * whether this host prepares worktrees, starting one, and resuming one after
 * an interruption.
 */
function heldThreadsOf(deps: HeldThreadDeps) {
  const { threads } = deps;
  const preparation = (): WorktreePreparation | null =>
    threads.continuation ? threads.preparation : null;
  const start = (
    prep: WorktreePreparation,
    threadId: string,
    opts: SpawnAgentOpts,
    options: ResolvedStepOptions,
    checkpoint: Checkpoint,
  ) =>
    prepareHeldThread({
      preparation: prep,
      threadId,
      threadIds: deps.threadIds,
      signal: deps.signal,
      checkpoint,
      write: deps.record.write,
      abandon: threads.abandon,
      adopt: deps.recordThread,
      start: () =>
        threads.continuation
          ? // The held thread's first message: the step's prompt, as its launch would have sent it.
            deps.followUp(threads.continuation, threadId, opts, options, checkpoint, true)
          : Promise.resolve({ ok: false, error: 'The agent could not start: no follow-ups.' }),
    });
  return {
    preparation,
    start,
    /** The launched thread as the step's (prepared first when it is held), or why it did not start. */
    async afterLaunch(
      launched: Awaited<ReturnType<typeof threads.launch>>,
      prep: WorktreePreparation | null,
      opts: SpawnAgentOpts,
      options: ResolvedStepOptions,
      checkpoint: Checkpoint,
    ): Promise<StepThread | ActionResult> {
      const threadId = launched.isOk() ? launched.value.threadId : undefined;
      if (threadId && prep) return start(prep, threadId, opts, options, checkpoint);
      if (threadId) {
        await checkpoint({ phase: 'thread', threadId });
        return { threadId: await deps.recordThread(threadId) };
      }
      await deps.record.write({ launchStartedAt: null });
      return {
        ok: false,
        error: launched.isErr()
          ? `The agent could not start: ${launched.error.message}`
          : 'The agent could not start: the runner returned no thread.',
      };
    },
    /**
     * Go on preparing `threadId` after an interruption; null when this host
     * does not prepare, or (`onlyHeld`, a thread found by its launch) it is not held.
     */
    async resume(
      threadId: string,
      opts: SpawnAgentOpts,
      options: ResolvedStepOptions,
      checkpoint: Checkpoint,
      onlyHeld = false,
    ): Promise<StepThread | ActionResult | null> {
      const prep = preparation();
      if (!prep || (onlyHeld && !(await isHeld(prep, threadId)))) return null;
      return start(prep, threadId, opts, options, checkpoint);
    },
  };
}

/** The body a step's new thread is launched with. */
function launchBody(
  scope: ActionCore['scope'],
  title: string,
  base: { baseBranch?: string; baseFromRemote?: boolean },
  opts: SpawnAgentOpts,
  options: ResolvedStepOptions,
): FactoryLaunchBody {
  const own = options.thread === 'new';
  const body: FactoryLaunchBody = {
    projectId: scope.projectId,
    title,
    mode: scope.mode,
    ...base,
    source: 'factory',
    // A step on its own (read-only) thread implements nothing: it reports no finding.
    prompt: own ? prompted(opts) : firstPrompted(opts),
    ...stepAgentBody(options),
  };
  // A step on its own thread may only read: the runner holds it to that
  // (its OS sandbox), whatever the agent tries; `plan` alone is a prompt.
  if (own) {
    body.readOnly = true;
    return body;
  }
  // A worktree thread is created on the run's branch, so the thread, its
  // worktree and the pull request share one branch. A step on its own
  // thread is read-only and reads the branch from the remote instead.
  // Required: every later step is refused on another branch (`expectedBranch`),
  // so a thread put on one named from its title could never go on.
  Object.assign(body, { branch: scope.branch, requireBranch: true });
  // The implementing agent never starts without its setup (`node_modules`).
  if (scope.mode === 'worktree') body.requireSetup = true;
  return body;
}

/** The agent steps of a run, and where a worktree run's branch starts. */
export function createStepThreads(
  core: ActionCore,
  caps: ThreadCapabilities,
  links: StepThreadLinks,
) {
  const { scope, threadIds, count, signal } = core;
  const { record, threads, pullRequest } = caps;
  const { stacking } = links;
  const { startBranch } = pullRequest;
  // How the run is named in its thread titles: `#<issue>`, or `run-<id>` without one.
  const label = factoryRunLabel({ id: scope.runId, issueNumber: scope.issueNumber });
  const titlePrefix = `[Factory] ${label} `;
  /**
   * The title prefix of a step's thread: the implementing thread's, or one of
   * its own for a `thread: new` step, so adopting an interrupted launch never
   * mistakes one for the other.
   */
  const titlePrefixOf = (options: ResolvedStepOptions) =>
    options.thread === 'new' ? `[Factory ${options.stepId}] ${label} ` : titlePrefix;
  const titleOf = (options: ResolvedStepOptions) =>
    `${titlePrefixOf(options)}${scope.issueTitle}`.slice(0, 200);

  /** Record the step's thread; the launch marker is cleared in the same write. */
  async function recordThread(threadId: string): Promise<string> {
    threadIds.push(threadId);
    // A fix after the pull request is open is a `fixing` step, not new work.
    await record.write({
      state: pullRequest.url() ? 'fixing' : 'working',
      threadIds: [...threadIds],
      launchStartedAt: null,
    });
    // Stopped while the launch was in flight: the stop missed this thread.
    if (signal.aborted) await threads.abandon(threadId);
    return threadId;
  }

  /** The thread an interrupted launch of this step started, if it got that far. */
  async function adoptInterrupted(
    step: number,
    options: ResolvedStepOptions,
  ): Promise<string | null> {
    const since = core.state.pendingLaunch;
    core.state.pendingLaunch = null;
    if (!since || step !== threadIds.length) return null;
    const found = await threads.find(titlePrefixOf(options), since);
    return found && !threadIds.includes(found) ? found : null;
  }

  /** Continue the run's first thread with this step's prompt (a later agent step). */
  async function followUp(
    continuation: FactoryContinuation,
    first: string,
    opts: SpawnAgentOpts,
    options: ResolvedStepOptions,
    checkpoint: Checkpoint = noCheckpoint,
    starts = false,
  ): Promise<StepThread | ActionResult> {
    const since = core.state.pendingLaunch;
    core.state.pendingLaunch = null;
    if (since && (await continuation.followedUpSince(first, since))) {
      // Sent before an interruption: wait for that run, do not send it twice.
      return {
        threadId: await recordThread(first),
        after: await interruptedAfter(continuation, first, since),
      };
    }
    const stage = stageEnvironmentOf(core.flow.stages, options);
    if ('error' in stage) return { ok: false, error: stage.error };
    const before = await continuation.completedAt(first);
    const sentAt = new Date().toISOString();
    await checkpoint({ phase: 'following-up', threadId: first, since: sentAt, before });
    await record.write({ launchStartedAt: sentAt });
    const prompt = starts ? firstPrompted(opts) : prompted(opts);
    const sent = await continuation.followUp(
      first,
      prompt,
      stepAgentBody(options),
      stage.environment,
    );
    if (sent.isErr()) {
      await record.write({ launchStartedAt: null });
      return { ok: false, error: `The agent could not continue: ${sent.error}` };
    }
    // A follow-up once the pull request is open is a fix (CI or conflict), not new work.
    if (pullRequest.url())
      await count(
        { ...core.state.metrics, agentFixes: core.state.metrics.agentFixes + 1 },
        { event: 'agent_fix' },
      );
    const after = { completedAt: before, sentAt };
    await checkpoint({ phase: 'thread', threadId: first, after });
    return { threadId: await recordThread(first), after };
  }

  /**
   * What an adopted (interrupted) follow-up waits for: when the thread last
   * finished before the follow-up was sent, the follow-up's own run has not
   * finished yet, so wait for `completedAt` to change.
   */
  async function interruptedAfter(
    continuation: FactoryContinuation,
    threadId: string,
    since: string,
  ): Promise<WaitAfter | undefined> {
    const current = await continuation.completedAt(threadId);
    const finishedBefore =
      current !== null && Date.parse(current) < Date.parse(since) - CLOCK_SLACK_MS;
    return finishedBefore ? { completedAt: current, sentAt: since } : undefined;
  }

  /**
   * Where a worktree run's branch starts: the remote's default branch, or the
   * branch the send chose to start from (a stacked run starts on its blocker's
   * either way). Not
   * knowing it fails the step, since the runner would then start from whatever
   * the enabler's checkout has (run #227 opened a pull request with 11 commits
   * that were not the agent's).
   */
  async function worktreeBase(): Promise<
    { baseBranch?: string; baseFromRemote?: boolean } | { error: string }
  > {
    const base = startBranch && !stacking.onBlocker() ? okAsync(startBranch) : stacking.base();
    if (scope.mode !== 'worktree' || !base) return {};
    const branch = await base;
    if (branch.isErr()) {
      return {
        error: `The agent could not start: the repository's default branch could not be read (${branch.error.message}).`,
      };
    }
    return { baseBranch: branch.value, baseFromRemote: true };
  }

  // The held implement thread of a preparing run (openspec worktree-setup-queue).
  const held = heldThreadsOf({ threads, record, threadIds, signal, recordThread, followUp });

  /** Start a new thread for this step, marked first so a crash in between is adopted. */
  async function launchNew(
    opts: SpawnAgentOpts,
    options: ResolvedStepOptions,
    checkpoint: Checkpoint = noCheckpoint,
  ): Promise<StepThread | ActionResult> {
    const base = await worktreeBase();
    if ('error' in base) return { ok: false, error: base.error };
    const since = new Date().toISOString();
    await checkpoint({ phase: 'launching', since });
    await record.write({ launchStartedAt: since });
    const body = launchBody(scope, titleOf(options), base, opts, options);
    // Its worktree is prepared before the run takes a slot (openspec
    // worktree-setup-queue): the agent is held until the slot is taken.
    const preparation = body.requireSetup ? held.preparation() : null;
    if (preparation) body.holdAgent = true;
    const stage = stageEnvironmentOf(core.flow.stages, options);
    if ('error' in stage) {
      await record.write({ launchStartedAt: null });
      return { ok: false, error: stage.error };
    }
    if (stage.environment) body.stageEnvironment = stage.environment;
    if (preparation) {
      // The slot goes back while the worktree is prepared.
      await record.write({ state: 'preparing', failureReason: PREPARING });
    }
    const launched = await threads.launch(body);
    return held.afterLaunch(launched, preparation, opts, options, checkpoint);
  }

  /** Record `threadId` in the display list unless a resumed step already did. */
  const rememberThread = async (threadId: string) =>
    threadIds.includes(threadId) ? threadId : recordThread(threadId);

  /**
   * The work a resumed journaled step checkpointed, adopted: its thread, or
   * the thread its interrupted launch started, or its follow-up when it was
   * sent. Undefined when there is nothing to adopt and the step starts over.
   */
  async function adoptCheckpoint(
    state: StepCheckpoint,
    checkpoint: Checkpoint,
    opts: SpawnAgentOpts,
    options: ResolvedStepOptions,
  ): Promise<StepThread | ActionResult | undefined> {
    if (state.phase === 'thread') {
      return { threadId: await rememberThread(state.threadId), after: state.after };
    }
    if (state.phase === 'preparing') {
      const resumed = await held.resume(state.threadId, opts, options, checkpoint);
      return resumed ?? { threadId: await rememberThread(state.threadId) };
    }
    if (state.phase === 'launching') {
      const found = await threads.find(titlePrefixOf(options), state.since);
      if (!found) return undefined;
      // A held thread its interrupted launch started: prepare it, as the launch would have.
      const resumed = await held.resume(found, opts, options, checkpoint, true);
      if (resumed) return resumed;
      await checkpoint({ phase: 'thread', threadId: found });
      return { threadId: await rememberThread(found) };
    }
    const continuation = threads.continuation;
    if (!continuation || !(await continuation.followedUpSince(state.threadId, state.since))) {
      return undefined;
    }
    // Sent before the interruption: wait for that run, do not send it twice.
    const after = { completedAt: state.before, sentAt: state.since };
    await checkpoint({ phase: 'thread', threadId: state.threadId, after });
    return { threadId: await rememberThread(state.threadId), after };
  }

  /** A journaled step's thread: adopted from its checkpoint, a follow-up, or new. */
  async function journaledThreadFor(
    opts: SpawnAgentOpts,
    options: ResolvedStepOptions,
  ): Promise<StepThread | ActionResult> {
    const execution = opts.execution;
    const checkpoint: Checkpoint = execution
      ? (state) => execution.checkpoint(state)
      : noCheckpoint;
    // The journal resumes the run; the launch marker belongs to the numbering path.
    core.state.pendingLaunch = null;
    const saved = STEP_CHECKPOINT.safeParse(execution?.resume?.recorded.data);
    const adopted = saved.success
      ? await adoptCheckpoint(saved.data, checkpoint, opts, options)
      : undefined;
    if (adopted) return adopted;
    const first = threadIds[0];
    if (first && threads.continuation && options.thread !== 'new') {
      return followUp(threads.continuation, first, opts, options, checkpoint);
    }
    return launchNew(opts, options, checkpoint);
  }

  /** The thread of the current agent step: recorded, continued, adopted, or new. */
  async function threadFor(
    opts: SpawnAgentOpts,
    options: ResolvedStepOptions,
    step: number,
  ): Promise<StepThread | ActionResult> {
    const recorded = threadIds[step];
    if (recorded) return { threadId: recorded, replayed: true };
    const first = threadIds[0];
    if (step > 0 && first && threads.continuation && options.thread !== 'new') {
      return followUp(threads.continuation, first, opts, options);
    }
    const adopted = await adoptInterrupted(step, options);
    return adopted ? { threadId: await recordThread(adopted) } : launchNew(opts, options);
  }

  /** The options this agent step runs with, the factory's overrides read now. */
  async function optionsOf(opts: SpawnAgentOpts, index: number): Promise<ResolvedStepOptions> {
    return resolveStepOptions({
      stepId: opts.stepId ?? `step-${index}`,
      step: opts,
      flowDefaults: opts.defaults,
      overrides: await threads.agentOptions.overrides(),
      project: threads.agentOptions.project ?? undefined,
    });
  }

  /** An agent step: a thread on the enabler's runner (the first, or a follow-up on it). */
  async function agentStep(opts: SpawnAgentOpts): Promise<ActionResult> {
    const startedAt = new Date().toISOString();
    const index = core.state.agentSteps++;
    const options = await optionsOf(opts, index);
    const step = record.legacyReplay
      ? await threadFor(opts, options, index)
      : await journaledThreadFor(opts, options);
    if (!('threadId' in step)) return step;
    if (!step.replayed) await record.noteStepOptions({ ...options, threadId: step.threadId });
    // A replayed step that a LATER recorded step continued on the same thread
    // finished before that one started: waiting on the thread now would read
    // the later step's run instead of this one.
    if (step.replayed && threadIds.slice(index + 1).includes(step.threadId)) {
      return { ok: true, output: '', metadata: { threadId: step.threadId, replayed: true } };
    }
    const outcome = await threads.wait(step.threadId, signal, step.after);
    const resent = await resendAfterLostSession(step, outcome, opts, options);
    const result = await withRefusedHosts(
      { threads, record, stages: core.flow.stages, runId: scope.runId },
      outcomeResult(step.threadId, resent ?? outcome),
      { stepId: options.stepId, threadId: step.threadId, since: startedAt },
    );
    if (result.ok && !step.replayed) core.noteAgentTurn(result.output);
    // The agent's fix is done: the run is back on its pull request (proof, CI,
    // review), not `fixing` until CI next writes a state. The board kept such a
    // run in Implementing as "Fixing CI" through its proof and integration (#619).
    if (result.ok && pullRequest.url()) await record.write({ state: 'pr_open' });
    return result;
  }

  /**
   * A follow-up whose agent could not resume its session fails at once (0
   * turns) and asks for the message again: the runner clears the session, and
   * the next message starts a new one with the thread's history in its prompt.
   * Send it once more and wait for that turn, as a person would (#455, #481:
   * a day-old session, and both runs parked for a person). Null when the
   * failure was anything else, or the step was not a follow-up.
   */
  async function resendAfterLostSession(
    step: StepThread,
    outcome: ThreadOutcome,
    opts: SpawnAgentOpts,
    options: ResolvedStepOptions,
  ): Promise<ThreadOutcome | null> {
    const continuation = threads.continuation;
    const lastError = threads.lastError;
    if (outcome.status !== 'failed' || !step.after || !continuation || !lastError) {
      return null;
    }
    const error = await lastError(step.threadId, step.after.sentAt);
    if (!error || !SESSION_LOST.test(error)) return null;
    const before = await continuation.completedAt(step.threadId);
    const sentAt = new Date().toISOString();
    const sent = await continuation.followUp(step.threadId, prompted(opts), stepAgentBody(options));
    if (sent.isErr()) return null;
    log.info('Issue factory sent a follow-up again after its agent lost its session', {
      namespace: 'factory',
      runId: scope.runId,
      threadId: step.threadId,
    });
    return threads.wait(step.threadId, signal, { completedAt: before, sentAt });
  }
  return { agentStep, worktreeBase };
}

/**
 * A flow's `run_command`, run by the runner in the run's own checkout (the
 * implementing thread's), never on the server. The exit code decides: a
 * non-zero exit, a timeout or a stop fails the step with the end of its output.
 */
export async function runCommandStep(
  core: ActionCore,
  caps: Pick<StepCapabilities, 'threads'>,
  opts: RunCommandOpts,
): Promise<ActionResult> {
  const { threadIds, signal } = core;
  const steps = caps.threads.steps;
  if (!steps) {
    return refused('run_command', 'this server cannot run factory steps on a runner.');
  }
  const threadId = threadIds[0];
  if (!threadId) {
    return {
      ok: false,
      error: 'run_command needs the run checkout: an agent step has to start it first.',
    };
  }
  const timeoutMs = opts.timeout ?? DEFAULT_STEP_TIMEOUT_MS;
  const run = await runStepOnRunner(
    steps,
    threadId,
    { kind: 'command', command: opts.command, timeoutMs },
    signal,
  );
  if (run.kind === 'unavailable') {
    return { ok: false, error: `run_command could not run: ${run.why}` };
  }
  if (run.result.kind !== 'command') return { ok: false, error: 'run_command: unexpected result.' };
  const { outcome, exitCode, stdout, stderr, durationMs } = run.result;
  const metadata = { outcome, exitCode, stdout, stderr, durationMs };
  if (outcome === 'passed') return { ok: true, output: stdout, metadata };
  const tail = (stderr.trim() || stdout.trim()).slice(-4000);
  const how = outcome === 'failed' ? `exited ${exitCode}` : outcome;
  return { ok: false, error: `The command ${how}:\n${tail}`, metadata };
}

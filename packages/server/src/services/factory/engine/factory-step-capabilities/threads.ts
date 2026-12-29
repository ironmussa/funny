/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: port
 * @domain layer: application
 *
 * The threads capability (openspec factory-step-capabilities, D2): the run's
 * agent threads on the enabler's runner, its read-only roles, and the jobs it
 * runs in a checkout (factory steps, the regression proof).
 */

import type { FactoryStageAgents } from '@funny/shared/contracts/factory';
import type { Result } from 'neverthrow';

import type { StartedThread, StartThreadError } from '../../../runner-thread-launcher.js';
import type { LastTurn, ThreadOutcome, WaitAfter } from '../../../thread-waits/thread-waits.js';
import type { ProjectAgentDefaults, StepOverrides } from '../../flow/index.js';
import type { FactoryProofDeps } from '../../proof/index.js';
import type { RoleRunner } from '../../role-runner/index.js';
import type { FactoryStepDeps } from '../../runner-jobs/index.js';
import type { FactoryContinuation, FactoryLaunchBody } from '../factory-action-provider/shared.js';
import type { KeptWorktree } from '../factory-thread-requests.js';

/** The read-only roles a flow step runs. */
export type StepRole = 'triage' | 'review';

/** What an agent step runs with, under the flow's own options. */
export interface AgentOptionSources {
  /** The factory's step overrides now: a change saved mid-run reaches the steps not started yet. */
  overrides(): Promise<StepOverrides>;
  /** The project's agent defaults (provider, model, effort); null: none. */
  project: ProjectAgentDefaults | null;
  /** The factory's agent choices per own stage now (openspec factory-stage-agents). */
  stageAgents(): Promise<FactoryStageAgents>;
}

/**
 * What a preparing run sees of its held implement thread (openspec
 * worktree-setup-queue, D9): still being set up (and where its setup stands
 * on the runner), ready (`idle` with its worktree), already started (a runner
 * that does not hold agents), failed (and why), or gone.
 */
export type PreparationLook =
  | {
      kind: 'setting-up';
      setup: { phase: string; queue?: string; position?: number } | null;
    }
  | { kind: 'ready' }
  | { kind: 'started' }
  | { kind: 'failed'; reason: string | null }
  | { kind: 'missing' };

/** A preparing run's worktree, held thread and slot. */
export interface WorktreePreparation {
  look(threadId: string): Promise<PreparationLook>;
  /** Say why the run waits (its queue place, or ready), only while it is `preparing`. */
  note(reason: string): Promise<void>;
  /**
   * Take a slot and move to `working` (a compare-and-set from `preparing`):
   * `busy` while every slot is taken, `gone` when the run is no longer preparing.
   */
  takeSlot(): Promise<'taken' | 'busy' | 'gone'>;
  /** Move to `working` without a slot check: its agent already started (an older runner). */
  adoptStarted(): Promise<void>;
  /** Wait before the next look (rejects or returns early when `signal` aborts). */
  pause(signal: AbortSignal): Promise<void>;
}

/** The run's threads, as the enabler's. */
export interface RunThreads {
  /** Start a thread on the enabler's runner. */
  launch(body: FactoryLaunchBody): Promise<Result<StartedThread, StartThreadError>>;
  /** A factory thread of the enabler titled with `titlePrefix`, created since `since`. */
  find(titlePrefix: string, since: string): Promise<string | null>;
  /** Stop a thread this run started after it was stopped. */
  abandon(threadId: string): Promise<void>;
  /** Resolves with the thread's terminal status (or why it never will reach one). */
  wait(threadId: string, signal: AbortSignal, after?: WaitAfter): Promise<ThreadOutcome>;
  /** Following up on the run's threads; null: each agent step starts a thread. */
  continuation: FactoryContinuation | null;
  /** The thread's last assistant message. */
  lastMessage(threadId: string): Promise<string | null>;
  /**
   * How the thread's last turn ended (its status, and whether the account
   * usage limit cut it); null when the thread is gone or this host cannot tell.
   */
  lastTurn(threadId: string): Promise<LastTurn | null>;
  /** The last error the thread's agent reported since `since`; null: not readable on this host. */
  lastError: ((threadId: string, since: string) => Promise<string | null>) | null;
  /**
   * The connections the sandbox refused the thread's commands since `since`
   * (`host:port`); null: not readable on this host.
   */
  refusedHosts: ((threadId: string, since: string) => Promise<string[]>) | null;
  agentOptions: AgentOptionSources;
  /** Remove the run's unchanged worktrees; the ones holding work found nowhere else are returned. */
  removeUnchanged(): Promise<KeptWorktree[]>;
  /** The role runner of `role`: launched as the enabler, adopted by title, noted on the run. */
  role(role: StepRole): RoleRunner;
  /** Factory steps (a flow's command, integrate) on the runner; null: not on this host. */
  steps: FactoryStepDeps | null;
  /** The regression proof on the runner; null: not on this host. */
  proof: FactoryProofDeps | null;
  /**
   * Prepare the implement thread's worktree before taking a slot (a `worktree`
   * run); null: the implement agent starts at once (no follow-ups or no
   * setup status on this host).
   */
  preparation: WorktreePreparation | null;
}

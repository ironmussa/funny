/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: application
 *
 * A preparing run's wait (openspec worktree-setup-queue, D9): while its held
 * implement thread's worktree is prepared on the runner the run holds no slot
 * and says where its setup stands; once the worktree is ready it takes a slot
 * (`preparing` → `working`), and its agent may start.
 */
import {
  encodeFactoryRunReason,
  FACTORY_RUN_REASON_TEXT,
} from '@funny/shared/contracts/factory-run-vocabulary';
import type { ActionResult } from '@funny/workflows/compiler';

import { recordHistogram } from '../../../../lib/telemetry.js';
import type { UpdateRunInput } from '../../runs/index.js';
import type { PreparationLook, WorktreePreparation } from '../factory-step-capabilities/index.js';
import type { Checkpoint, StepThread } from './shared.js';

/** What a run says while its worktree is prepared and its setup is not queued. */
export const PREPARING = FACTORY_RUN_REASON_TEXT.preparing;
const READY = FACTORY_RUN_REASON_TEXT['preparing-ready'];

/** How often a preparing run looks at its thread and, once ready, for a free slot. */
export const PREPARE_POLL_MS = 5_000;

/**
 * Looks in a row at which the runner has no record of a setup still running:
 * it restarted and lost it, and the thread would stay `setting_up` for good.
 */
const LOST_SETUP_LOOKS = 3;

export type PrepareOutcome =
  /** The run took a slot and is `working`: send the agent its prompt. */
  | { kind: 'taken' }
  /** The runner started the agent itself (it does not hold agents): adopt it. */
  | { kind: 'started' }
  | { kind: 'failed'; error: string };

/** Why a setting-up run waits: its queue place, or just preparing. */
function settingUpReason(setup: Extract<PreparationLook, { kind: 'setting-up' }>['setup']): string {
  if (setup?.phase !== 'queued' || !setup.position) return PREPARING;
  return encodeFactoryRunReason({
    kind: 'preparing-queued',
    queue: setup.queue ?? 'setup',
    position: setup.position,
  });
}

/** One look's answer: an outcome that ends the wait, or the reason to say while it goes on. */
type LookStep = { done: PrepareOutcome } | { say: string };

const failed = (error: string): PrepareOutcome => ({ kind: 'failed', error });

/** Wait for the held thread's worktree, then for a slot; never throws. */
export async function waitForSlot(
  preparation: WorktreePreparation,
  threadId: string,
  signal: AbortSignal,
  now: () => number = Date.now,
): Promise<PrepareOutcome> {
  const clock: PrepareClock = { started: now(), readyAt: null, lostLooks: 0, now };
  let said: string | null = null;
  while (!signal.aborted) {
    const step = await lookOnce(preparation, await preparation.look(threadId), clock);
    if ('done' in step) return step.done;
    if (step.say !== said) {
      said = step.say;
      await preparation.note(step.say);
    }
    try {
      await preparation.pause(signal);
    } catch {
      break;
    }
  }
  return failed('The run was stopped while it prepared its worktree.');
}

interface PrepareClock {
  started: number;
  readyAt: number | null;
  lostLooks: number;
  now: () => number;
}

/** What one look at the held thread means for the run. */
async function lookOnce(
  preparation: WorktreePreparation,
  look: PreparationLook,
  clock: PrepareClock,
): Promise<LookStep> {
  switch (look.kind) {
    case 'missing':
      return { done: failed('The agent could not start: its thread is gone.') };
    case 'failed':
      return {
        done: failed(`The agent thread failed: ${look.reason ?? 'its worktree setup failed'}`),
      };
    case 'started':
      await preparation.adoptStarted();
      return { done: { kind: 'started' } };
    case 'setting-up':
      clock.lostLooks = look.setup?.phase === 'unknown' ? clock.lostLooks + 1 : 0;
      return clock.lostLooks >= LOST_SETUP_LOOKS
        ? {
            done: failed(
              'The runner restarted while it prepared the worktree, and the setup was lost: retry the run.',
            ),
          }
        : { say: settingUpReason(look.setup) };
    case 'ready':
      return readyLook(preparation, clock);
  }
}

/** A ready worktree: take a slot, or say it waits for one. */
async function readyLook(preparation: WorktreePreparation, clock: PrepareClock): Promise<LookStep> {
  clock.readyAt ??= clock.now();
  const taken = await preparation.takeSlot();
  if (taken === 'gone') return { done: failed('The run stopped preparing.') };
  if (taken === 'busy') return { say: READY };
  recordHistogram('factory.run.preparing.duration', clock.readyAt - clock.started, { unit: 'ms' });
  recordHistogram('factory.run.slot_wait.duration', clock.now() - clock.readyAt, { unit: 'ms' });
  return { done: { kind: 'taken' } };
}

/** A thread still held for its preparation: being set up, or ready and idle. */
export async function isHeld(preparation: WorktreePreparation, threadId: string): Promise<boolean> {
  const look = await preparation.look(threadId);
  return look.kind === 'setting-up' || look.kind === 'ready';
}

/** What `prepareHeldThread` needs of its step. */
export interface HeldThreadStep {
  preparation: WorktreePreparation;
  threadId: string;
  /** The run's agent threads, one per step (mutable: the step's own list). */
  threadIds: string[];
  signal: AbortSignal;
  checkpoint: Checkpoint;
  write: (input: UpdateRunInput) => Promise<void>;
  abandon: (threadId: string) => Promise<void>;
  /** Record the thread as the step's, as a launched one (an older runner started its agent). */
  adopt: (threadId: string) => Promise<string>;
  /** Send the step's prompt to the thread as its first message, and wait as a follow-up. */
  start: () => Promise<StepThread | ActionResult>;
}

/**
 * The run is `preparing` (no slot) while its held thread's worktree is
 * prepared; once it is ready, the run takes a slot and the step's prompt
 * starts the agent as the thread's first message (openspec
 * worktree-setup-queue, D9). A setup that failed fails the step.
 */
export async function prepareHeldThread(step: HeldThreadStep): Promise<StepThread | ActionResult> {
  const { preparation, threadId, threadIds, signal, checkpoint } = step;
  await checkpoint({ phase: 'preparing', threadId });
  // Shown on the run at once (the step chain, stop); the state stays `preparing`.
  if (!threadIds.includes(threadId)) {
    await step.write({ threadIds: [...threadIds, threadId], launchStartedAt: null });
  }
  if (signal.aborted) await step.abandon(threadId);
  const ready = await waitForSlot(preparation, threadId, signal);
  if (ready.kind === 'failed') return { ok: false, error: ready.error };
  // The step records its thread below, once: the entry written while it
  // prepared (now, or before a restart) is that same step's.
  if (threadIds.at(-1) === threadId) threadIds.pop();
  if (ready.kind === 'started') {
    // A runner that does not hold agents started it with the launch's prompt.
    await checkpoint({ phase: 'thread', threadId });
    return { threadId: await step.adopt(threadId) };
  }
  return step.start();
}

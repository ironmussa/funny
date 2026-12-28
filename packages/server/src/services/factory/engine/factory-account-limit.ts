/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * The watcher's side of an account-limit pause (openspec
 * factory-account-limit-pause, D3/D4). Each tick of a factory reads its
 * enabler's open pauses, moves each along (`advanceAccountPause`), and hands
 * the one still open to the tick, which then admits nothing and starts no
 * trigger. A pause opens in the run's waits (`build-account-limit.ts`); a
 * probe passes there too, since only the wait sees its thread run. Every move
 * is a compare-and-set in `runs/factory-account-pauses.ts`, so two processes
 * ticking factories of the same member move a pause once.
 */

import {
  ACCOUNT_LIMIT_WAIT,
  decodeFactoryRunReason,
} from '@funny/shared/contracts/factory-run-vocabulary';

import { log } from '../../../lib/logger.js';
import { metric } from '../../../lib/telemetry.js';
import { signalThreadTerminal } from '../../thread-waits/thread-waits.js';
import {
  createAccountPausesRepository,
  IN_FLIGHT_STATES,
  type AccountPause,
  type AccountPausesRepository,
  type FactoryRunView,
} from '../runs/index.js';
import type { FactoryWatcherContext } from './factory-watcher-state.js';

/** How long after the provider's reset time the first probe starts. */
export const PROBE_MARGIN_MS = 2 * 60 * 1000;
/** Without a reset time: how long after the limit was last seen the next probe starts. */
export const UNKNOWN_RESET_PROBE_MS = 30 * 60 * 1000;
/** A probe that has not passed or hit the limit after this long is given up (its follow-up never ran). */
export const PROBE_TIMEOUT_MS = 30 * 60 * 1000;

/** One pause transition, logged and counted (`factory.account_limit`). */
export function noteAccountPauseTransition(
  transition: string,
  details: Record<string, string | number | null>,
): void {
  log.info(`Issue factory account-limit pause: ${transition}`, {
    namespace: 'factory',
    transition,
    ...details,
  });
  metric('factory.account_limit', 1, { unit: '1', type: 'sum', attributes: { transition } });
}

/** What the watcher reads of a pause's runs. */
export interface AccountPauseRuns {
  /** The factory's runs, newest first. */
  list(): Promise<FactoryRunView[]>;
  /** One run, or null when gone. */
  get(runId: string): Promise<FactoryRunView | null>;
}

/** A factory's runs, as the pause reads them; an unreadable list or run reads as none. */
function accountPauseRuns(
  w: Pick<FactoryWatcherContext, 'runs'>,
  factoryId: string,
): AccountPauseRuns {
  return {
    list: async () => (await w.runs.list(factoryId)).unwrapOr([]),
    get: async (runId) => (await w.runs.get(runId)).unwrapOr(null),
  };
}

const inFlight: ReadonlySet<string> = new Set(IN_FLIGHT_STATES);

/** A run in flight whose step waits for the account usage limit to lift. */
const waitsOnAccountLimit = (run: Pick<FactoryRunView, 'state' | 'failureReason'>) =>
  inFlight.has(run.state) && decodeFactoryRunReason(run.failureReason)?.kind === 'account-limit';

/** When a paused pause is due for a probe (epoch ms). */
function probeDueAt(pause: AccountPause): number {
  return pause.resetsAt
    ? Date.parse(pause.resetsAt) + PROBE_MARGIN_MS
    : Date.parse(pause.updatedAt) + UNKNOWN_RESET_PROBE_MS;
}

/** Wake the waits on a run's threads now, instead of at their next poll. */
function wake(run: FactoryRunView): void {
  for (const threadId of run.threadIds) signalThreadTerminal(threadId);
}

type PauseKey = { userId: string; provider: string };

/** A probe whose run left its wait, or that ran past its timeout, goes back to paused. */
async function advanceProbe(
  pauses: AccountPausesRepository,
  runs: AccountPauseRuns,
  pause: AccountPause,
  now: number,
): Promise<AccountPause | null> {
  const runId = pause.probeRunId;
  if (!runId) return pause;
  const probe = await runs.get(runId);
  const started = pause.probeStartedAt ? Date.parse(pause.probeStartedAt) : 0;
  const lost = !probe || !inFlight.has(probe.state) || now - started > PROBE_TIMEOUT_MS;
  if (!lost) return pause;
  const key = keyOf(pause);
  const moved = await pauses.probeLost(key, runId);
  if (moved.isOk() && moved.value) noteAccountPauseTransition('probe_lost', { ...key, runId });
  return reread(pauses, key);
}

/**
 * A paused pause whose reset passed wakes its oldest waiting run as the probe;
 * with no run waiting it expires (the next admitted run is the probe).
 */
async function advancePaused(
  pauses: AccountPausesRepository,
  runs: AccountPauseRuns,
  pause: AccountPause,
  now: number,
): Promise<AccountPause | null> {
  if (now < probeDueAt(pause)) return pause;
  const key = keyOf(pause);
  // The oldest waiting run: the list is newest first.
  const candidate = (await runs.list()).filter(waitsOnAccountLimit).at(-1);
  if (!candidate) {
    const lifted = await pauses.resume(key);
    if (lifted.isOk() && lifted.value) noteAccountPauseTransition('expired', key);
    return reread(pauses, key);
  }
  const started = await pauses.startProbe(key, candidate.id);
  if (started.isOk() && started.value) {
    noteAccountPauseTransition('probe_started', { ...key, runId: candidate.id });
    wake(candidate);
  }
  return reread(pauses, key);
}

const keyOf = (pause: AccountPause): PauseKey => ({
  userId: pause.userId,
  provider: pause.provider,
});

/**
 * Move one open pause along, as far as this tick can (`advancePaused`,
 * `advanceProbe`). Resolves the pause still open after the move, or null.
 */
export function advanceAccountPause(
  pauses: AccountPausesRepository,
  runs: AccountPauseRuns,
  pause: AccountPause,
  now: number,
): Promise<AccountPause | null> {
  return pause.state === 'probing'
    ? advanceProbe(pauses, runs, pause, now)
    : advancePaused(pauses, runs, pause, now);
}

async function reread(
  pauses: AccountPausesRepository,
  key: PauseKey,
): Promise<AccountPause | null> {
  const now = await pauses.active(key);
  return now.isOk() ? now.value : null;
}

/**
 * The enabler's pauses after this tick moved them: the one that still holds
 * admissions (the latest reset, an unknown one last), or null.
 */
export async function superviseAccountPauses(
  pauses: AccountPausesRepository,
  runs: AccountPauseRuns,
  userId: string,
  now: number,
): Promise<AccountPause | null> {
  const open = await pauses.activeForUser(userId);
  if (open.isErr()) {
    log.warn('Issue factory could not read the account-limit pauses', {
      namespace: 'factory',
      userId,
      error: open.error.message,
    });
    return null;
  }
  let holding: AccountPause | null = null;
  for (const pause of open.value) {
    const after = await advanceAccountPause(pauses, runs, pause, now);
    if (after && (!holding || (after.resetsAt ?? '') > (holding.resetsAt ?? ''))) holding = after;
  }
  return holding;
}

/** A factory tick's look at its enabler's pauses: moved along, then the one that holds, or null. */
export function accountPauseOf(
  w: Pick<FactoryWatcherContext, 'runs' | 'deps'>,
  factory: { id: string; userId: string },
): Promise<AccountPause | null> {
  return superviseAccountPauses(
    w.deps.accountPauses ?? createAccountPausesRepository(),
    accountPauseRuns(w, factory.id),
    factory.userId,
    Date.now(),
  );
}

/** Why the factory admits nothing while its enabler's account limit lasts. */
export function accountLimitBlockedReason(pause: Pick<AccountPause, 'resetsAt'>): string {
  const until = pause.resetsAt ? ` until ${pause.resetsAt}` : ', reset time unknown';
  return `The ${ACCOUNT_LIMIT_WAIT} of the member who turned the factory on was reached${until}. Runs cut by it wait in place and continue after it; nothing new starts until then.`;
}

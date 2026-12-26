/**
 * @domain subdomain: Runner Infrastructure
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Which waiting sandbox starts next, and when (openspec
 * factory-sandbox-capacity, D4 and D6). Pure: the queue reads the facts and
 * writes what these rules answer.
 */

import { roleOfThreadTitle } from '../factory/role-runner/index.js';

/** Order of the waiting threads: lower first, oldest first within one. */
export const SANDBOX_RANKS = {
  /** A person's message. */
  person: 0,
  /** What a run needs to merge. */
  review: 10,
  /** The next message to a run's own thread. */
  runFollowUp: 11,
  /** Any other step of a run in progress. */
  runStep: 12,
  /** A thread an agent started, or messaged. */
  crew: 20,
  /** An issue nobody worked on yet, or an automation's run: nobody waits for it. */
  newRun: 30,
} as const;

export interface RankedThread {
  title: string;
  source: string | null;
  /** The thread that started it, when an agent did. */
  parentThreadId: string | null;
}

/** Titles of the threads that begin a run: its implementer (`[Factory] #7 …`). */
const IMPLEMENTER_PREFIX = '[Factory] ';

/** The place in line of a new sandbox. */
export function rankOfCreate(thread: RankedThread): number {
  if (thread.source === 'factory') {
    const role = roleOfThreadTitle(thread.title);
    if (role === 'review' || role === 'comments') return SANDBOX_RANKS.review;
    if (role === 'triage') return SANDBOX_RANKS.newRun;
    if (role === null && thread.title.startsWith(IMPLEMENTER_PREFIX)) return SANDBOX_RANKS.newRun;
    return SANDBOX_RANKS.runStep;
  }
  if (thread.source === 'automation') return SANDBOX_RANKS.newRun;
  return thread.source === 'agent-spawn' ? SANDBOX_RANKS.crew : SANDBOX_RANKS.person;
}

/** The place in line of a wake the server asked for; a person's is `person`. */
export function rankOfServerWake(thread: RankedThread): number {
  if (thread.source === 'automation') return SANDBOX_RANKS.newRun;
  return thread.source === 'factory' ? SANDBOX_RANKS.runFollowUp : SANDBOX_RANKS.crew;
}

/** Machines kept for work already in progress: a tenth of the maximum, at least one. */
export function reservedMachines(max: number): number {
  return max > 1 ? Math.max(1, Math.floor(max / 10)) : 0;
}

/** Whether a sandbox of `rank` may take a machine now. `max` null: the provider decides. */
export function hasRoom(input: { used: number; max: number | null; rank: number }): boolean {
  if (input.max === null) return true;
  const reserved = input.rank >= SANDBOX_RANKS.newRun ? reservedMachines(input.max) : 0;
  return input.used < input.max - reserved;
}

/** The pace of a connection nothing is known about: the smallest plan's. */
export const DEFAULT_STARTS_PER_MINUTE = 30;
const MAX_STARTS_PER_MINUTE = 100;
/** Added after each minute without a refusal. */
const PACE_STEP = 2;
const MINUTE_MS = 60_000;
/** How long a full plan is left alone, unless one of its machines stops first. */
const FULL_RETRY_MS = MINUTE_MS;
/** When the provider refused a start and did not say for how long. */
const DEFAULT_PACE_WAIT_MS = 15_000;

/** Between two starts: spread over the minute, never a burst. */
export const startSpacingMs = (startsPerMinute: number): number =>
  Math.ceil(MINUTE_MS / startsPerMinute);

/** The pace after a start: a little faster once a minute passed without a refusal. */
export function paceAfterStart(startsPerMinute: number, sinceChangeMs: number): number {
  return sinceChangeMs >= MINUTE_MS
    ? Math.min(MAX_STARTS_PER_MINUTE, startsPerMinute + PACE_STEP)
    : startsPerMinute;
}

export interface StartRefusalFacts {
  cause: 'full' | 'rate-limited';
  retryAfterMs?: number;
}

interface StartHold {
  blockedBy: 'full' | 'pace';
  waitMs: number;
  startsPerMinute: number;
}

/** What a refused start does to its connection. */
export function holdAfterRefusal(refusal: StartRefusalFacts, startsPerMinute: number): StartHold {
  if (refusal.cause === 'full') {
    return { blockedBy: 'full', waitMs: FULL_RETRY_MS, startsPerMinute };
  }
  const waitMs = Math.max(1_000, refusal.retryAfterMs ?? DEFAULT_PACE_WAIT_MS);
  return {
    blockedBy: 'pace',
    waitMs,
    // A longer wait is an hourly or daily limit: the pace per minute was not the problem.
    startsPerMinute:
      waitMs <= MINUTE_MS ? Math.max(1, Math.floor(startsPerMinute / 2)) : startsPerMinute,
  };
}

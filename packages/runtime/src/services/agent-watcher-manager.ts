/**
 * @domain subdomain: Watchers
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 * @domain depends: RuntimeServiceProvider, ThreadMessaging, WSBroker
 *
 * Agent watchers (deferred-wake "snooze").
 *
 * An agent registers a watcher via the `funny_watch` tool: "wake this thread
 * in N ms". The watcher outlives the agent's turn. A single heartbeat scanner
 * (NOT one timer per watcher) polls the DB for due watchers. The DB row is
 * the source of truth; this in-memory scanner holds no durable state, so a
 * runner restart just re-arms it from the pending rows in the DB.
 *
 * Pure snooze: funny runs no check command. When a watcher fires we wake the
 * agent (via `sendMessage`, which starts the agent if idle or queues the
 * follow-up if a turn is in flight) and let the agent decide to conclude or
 * reschedule (`createOrReschedule` for the same key).
 *
 * NOTE: distinct from the git file-watchers in `git-watcher-service.ts`.
 */

import type { Watcher, WatcherStatus } from '@funny/shared';
import { errorMessage } from '@funny/shared/errors';
import { nanoid } from 'nanoid';

import { log } from '../lib/logger.js';
import { isAgentRunning } from './agent-runner-control.js';
import { createScanFailureLog } from './scan-failure-log.js';
import { isServerSessionActive, onServerSessionActive } from './server-session.js';
import { getServices } from './service-registry.js';
import { shutdownManager, ShutdownPhase } from './shutdown-manager.js';
import { sendMessage } from './thread-service/messaging.js';
import { withWakeHeld } from './thread-service/rewind-claims.js';
import { wsBroker } from './ws-broker.js';

// ── Tunables (see design.md open questions) ──────────────────────
/** Sub-minute snoozes defeat the purpose and risk rapid wake loops. */
const MIN_DELAY_MS = 60_000;
/** Runaway backstop — the agent drives rescheduling, so this is rarely hit. */
const DEFAULT_MAX_WAKES = 20;
/** Hard lifetime ceiling so a never-concluded watcher can't poll forever. */
const DEFAULT_DEADLINE_MS = 60 * 60_000;
/** Retry only after repository failures; successful idle scans stay timer-free. */
const SCAN_RETRY_MS = 5_000;

const NS = 'agent-watcher';

let scanner: ReturnType<typeof setTimeout> | null = null;
let scannerDueAt: number | null = null;
let started = false;
/** Re-entrancy guard so a slow scan can't overlap the next heartbeat. */
let scanning = false;
/** The same guard for the read that re-arms the timer: a request made during it runs after it. */
let rearming = false;
let rearmRequested = false;
let unsubscribeSession: (() => void) | null = null;
/** Shared by the due scan and the re-arm, so one outage is one warning. */
const scanFailures = createScanFailureLog(NS);

type WatcherEventType =
  | 'watcher:created'
  | 'watcher:fired'
  | 'watcher:rescheduled'
  | 'watcher:completed'
  | 'watcher:cancelled';

function emit(userId: string, type: WatcherEventType, watcher: Watcher): void {
  wsBroker.emitToUser(userId, { type, threadId: watcher.threadId, data: { watcher } });
}

// ── Create / reschedule (the sole creation path: funny_watch) ─────

export interface CreateOrRescheduleArgs {
  threadId: string;
  userId: string;
  /** Stable dedupe key per logical thing the agent is watching. */
  key: string;
  label: string;
  /** Delay until the next wake, in ms (clamped to MIN_DELAY_MS). */
  delayMs: number;
  maxWakes?: number;
  /** Relative ms from now; converted to an absolute deadline. */
  deadlineMs?: number;
}

/**
 * Idempotent by `(threadId, key)`: if a live watcher exists, re-arm it
 * (reschedule); otherwise create one. This unifies "schedule a check" and
 * "give it 5 more minutes" into a single operation, so a duplicate call —
 * or a nudge-induced second call — never produces two rows.
 */
export function createOrReschedule(args: CreateOrRescheduleArgs): Promise<Watcher> {
  // The read and the insert are two steps (no unique index on the pair), so
  // two calls in flight (one turn's parallel tool calls) would both insert.
  // Calls for one (threadId, key) run one after another.
  const slot = `${args.threadId}\u0000${args.key}`;
  const previous = pendingByKey.get(slot) ?? Promise.resolve();
  const next = previous.then(() => createOrRescheduleNow(args));
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  pendingByKey.set(slot, settled);
  void settled.then(() => {
    if (pendingByKey.get(slot) === settled) pendingByKey.delete(slot);
  });
  return next;
}

const pendingByKey = new Map<string, Promise<void>>();

async function createOrRescheduleNow(args: CreateOrRescheduleArgs): Promise<Watcher> {
  const now = Date.now();
  const delayMs = Math.max(args.delayMs, MIN_DELAY_MS);
  const nextWakeAt = now + delayMs;

  const existing = await getServices().watchers.getLiveWatcherByThreadKey(args.threadId, args.key);
  // A watcher cancelled since the read above is not re-armed: a new one is created.
  const rearmed =
    existing &&
    (await getServices().watchers.updateWatcher(existing.id, {
      nextWakeAt,
      lastDelayMs: delayMs,
      status: 'pending',
    }));
  if (existing && rearmed) {
    const updated: Watcher = { ...existing, nextWakeAt, lastDelayMs: delayMs, status: 'pending' };
    armScannerAt(nextWakeAt);
    emit(args.userId, 'watcher:rescheduled', updated);
    log.info('Watcher rescheduled', { namespace: NS, watcherId: existing.id, delayMs });
    return updated;
  }

  const iso = new Date(now).toISOString();
  const watcher: Watcher = {
    id: nanoid(),
    threadId: args.threadId,
    userId: args.userId,
    key: args.key,
    label: args.label,
    nextWakeAt,
    lastDelayMs: delayMs,
    wakeCount: 0,
    maxWakes: args.maxWakes ?? DEFAULT_MAX_WAKES,
    deadline: now + (args.deadlineMs ?? DEFAULT_DEADLINE_MS),
    status: 'pending',
    createdAt: iso,
    updatedAt: iso,
  };
  await getServices().watchers.insertWatcher(watcher);
  armScannerAt(nextWakeAt);
  emit(args.userId, 'watcher:created', watcher);
  log.info('Watcher created', { namespace: NS, watcherId: watcher.id, delayMs });
  return watcher;
}

// ── Scanner ──────────────────────────────────────────────────────

/** Without a session nothing is asked: the next active session re-arms (`startAgentWatchers`). */
async function scanOnce(): Promise<void> {
  if (scanning || !started || !isServerSessionActive()) return;
  scanning = true;
  try {
    const now = Date.now();
    const due = await getServices().watchers.listDueWatchers(now);
    scanFailures.answered();
    if (!started) return;
    for (const w of due) {
      await withWakeHeld(w.threadId, () => fire(w, now)).catch((err) => {
        log.error('Watcher fire failed', {
          namespace: NS,
          watcherId: w.id,
          error: errorMessage(err),
        });
      });
    }
  } catch (err) {
    scanFailures.failed('Watcher scan failed', err);
  } finally {
    scanning = false;
    void rearmScanner();
  }
}

/** Keep a single one-shot timer for the earliest pending watcher. */
function armScannerAt(dueAt: number): void {
  if (!started || scanning) return;
  if (scannerDueAt != null && scannerDueAt <= dueAt) return;
  if (scanner) clearTimeout(scanner);

  scannerDueAt = dueAt;
  const delayMs = Math.min(Math.max(0, dueAt - Date.now()), 2_147_483_647);
  scanner = setTimeout(() => {
    scanner = null;
    scannerDueAt = null;
    void scanOnce();
  }, delayMs);
}

async function rearmScanner(): Promise<void> {
  if (!started || scanning || !isServerSessionActive()) return;
  if (rearming) {
    rearmRequested = true;
    return;
  }
  rearming = true;
  try {
    const pending = await getServices().watchers.listPendingWatchers();
    if (!started) return;
    const nextWakeAt = pending.reduce(
      (earliest, watcher) => Math.min(earliest, watcher.nextWakeAt),
      Number.POSITIVE_INFINITY,
    );
    // With a watcher already due, the scan that follows says whether the outage is over.
    if (nextWakeAt > Date.now()) scanFailures.answered();
    if (Number.isFinite(nextWakeAt)) armScannerAt(nextWakeAt);
  } catch (err) {
    scanFailures.failed('Failed to re-arm watcher scanner', err);
    armScannerAt(Date.now() + SCAN_RETRY_MS);
  } finally {
    rearming = false;
    if (rearmRequested) {
      rearmRequested = false;
      void rearmScanner();
    }
  }
}

async function fire(watcher: Watcher, now: number): Promise<void> {
  // Caps: deadline passed or wake budget exhausted → expire, do NOT wake.
  const deadlinePassed = watcher.deadline != null && now > watcher.deadline;
  const overWakeBudget = watcher.wakeCount + 1 > watcher.maxWakes;
  if (deadlinePassed || overWakeBudget) {
    if (!(await setStatus(watcher, 'expired'))) return;
    emit(watcher.userId, 'watcher:completed', { ...watcher, status: 'expired' });
    log.info('Watcher expired', {
      namespace: NS,
      watcherId: watcher.id,
      reason: deadlinePassed ? 'deadline' : 'maxWakes',
    });
    return;
  }

  const wakeCount = watcher.wakeCount + 1;
  // Only the watcher the scan read: still pending AND still due at the time it
  // was due then. A watcher re-armed (snoozed) since keeps its new time.
  const applied = await getServices().watchers.updateWatcher(
    watcher.id,
    { status: 'fired', wakeCount },
    { expectedNextWakeAt: watcher.nextWakeAt },
  );
  if (!applied) {
    // Cancelled, finished or re-armed between the scan and now: do not wake the agent.
    log.info('Watcher no longer due, not fired', { namespace: NS, watcherId: watcher.id });
    return;
  }
  const fired: Watcher = { ...watcher, status: 'fired', wakeCount };
  emit(watcher.userId, 'watcher:fired', fired);

  // Wake the agent. If a turn is in flight we force-queue so we NEVER interrupt
  // it (regardless of the project's followUpMode); the queued follow-up is
  // delivered when the turn completes. If the thread is idle, sendMessage
  // starts the agent immediately.
  const result = await sendMessage({
    threadId: watcher.threadId,
    userId: watcher.userId,
    content: renderFollowUp(fired),
    forceQueue: isAgentRunning(watcher.threadId),
    deliverWhileJobRuns: true,
  });
  if (result.isErr()) {
    log.error('Watcher wake failed to deliver', {
      namespace: NS,
      watcherId: watcher.id,
      error: result.error.message,
    });
  }
}

function renderFollowUp(w: Watcher): string {
  const minutes = Math.max(1, Math.round(w.lastDelayMs / 60_000));
  return (
    `⏰ Watcher "${w.label}" fired — the ~${minutes} minute(s) you scheduled have elapsed ` +
    `(check #${w.wakeCount} of up to ${w.maxWakes}). Re-check now. If it's still not done, ` +
    `call funny_watch again with the same key to snooze; otherwise conclude.`
  );
}

// ── Status ───────────────────────────────────────────────────────

async function setStatus(watcher: Watcher, status: WatcherStatus): Promise<boolean> {
  return getServices().watchers.updateWatcher(watcher.id, { status });
}

// ── Lifecycle ────────────────────────────────────────────────────

/**
 * Rehydrate a one-shot timer for the earliest pending watcher, at each session
 * with the server (the first one and every reconnection). With no pending
 * rows there is no timer and no recurring DB query while the runtime is idle.
 */
export function startAgentWatchers(): void {
  if (started) return;
  started = true;
  unsubscribeSession = onServerSessionActive(() => void rearmScanner());
  void rearmScanner();
  log.info('Agent watcher scanner started', { namespace: NS, mode: 'on-demand' });
}

export function stopAgentWatchers(): void {
  started = false;
  unsubscribeSession?.();
  unsubscribeSession = null;
  rearmRequested = false;
  if (scanner) {
    clearTimeout(scanner);
    scanner = null;
  }
  scannerDueAt = null;
}

shutdownManager.register(
  'agent-watcher-manager',
  () => stopAgentWatchers(),
  ShutdownPhase.SERVICES,
);

/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: application
 * @domain depends: AgentOrchestrator
 *
 * Periodically reaps idle, turn-terminal agent processes so their process
 * trees (and the MCP servers they spawned) stop consuming memory. Selection
 * and termination live in the orchestrator (`getIdleCandidates` /
 * `reapIdleAgent`); this service owns only the clock and the provider policy.
 */

import type { AgentOrchestrator, IdleReapPolicy } from '@funny/core/agents';
import { scheduleRepeating } from '@funny/shared/async';
import { errorMessage } from '@funny/shared/errors';

import { log } from '../lib/logger.js';

export interface IdleReaperConfig {
  policy: IdleReapPolicy;
  sweepMs: number;
}

/** Parse a non-negative integer env var, falling back to `def`. */
function nonNegInt(raw: string | undefined, def: number): number {
  if (raw === undefined || raw.trim() === '') return def;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : def;
}

/**
 * Read reaper config from the environment.
 * - `FUNNY_AGENT_IDLE_REAP_MS` (default 600000) — non-claude idle window.
 * - `FUNNY_AGENT_IDLE_REAP_MS_CLAUDE` (default 1800000 = 30 min) — claude window.
 *   Longer than the default window because reaping a claude process discards
 *   its warm prompt cache; after 30 idle minutes that cache has expired anyway,
 *   while the CLI and its MCP servers keep hundreds of MB alive (steer-mode
 *   threads keep their process until stopped). Reaping is non-destructive: the
 *   next message resumes the persisted session, and a process mid-turn or
 *   waiting on a permission / question has no `result` yet, so it is never a
 *   candidate.
 * - `FUNNY_AGENT_IDLE_SWEEP_MS` (default 60000) — sweep interval; `0` disables the reaper.
 * A window of `0` disables reaping for that class.
 */
export function loadIdleReaperConfig(env: NodeJS.ProcessEnv = process.env): IdleReaperConfig {
  return {
    policy: {
      defaultIdleMs: nonNegInt(env.FUNNY_AGENT_IDLE_REAP_MS, 600_000),
      claudeIdleMs: nonNegInt(env.FUNNY_AGENT_IDLE_REAP_MS_CLAUDE, 1_800_000),
    },
    sweepMs: nonNegInt(env.FUNNY_AGENT_IDLE_SWEEP_MS, 60_000),
  };
}

/** Just the orchestrator surface the reaper needs (keeps tests trivial to fake). */
type ReapableOrchestrator = Pick<AgentOrchestrator, 'getIdleCandidates' | 'reapIdleAgent'>;

type SweepSchedule = ReturnType<typeof scheduleRepeating>;

// The running sweep schedule, kept across `bun --watch` module reloads.
declare global {
  var __funnyIdleReaperSchedule: SweepSchedule | undefined;
}

export class IdleReaper {
  private schedule: SweepSchedule | null = null;

  constructor(
    private orchestrator: ReapableOrchestrator,
    private config: IdleReaperConfig = loadIdleReaperConfig(),
  ) {}

  start(): void {
    if (this.config.policy.defaultIdleMs <= 0 && this.config.policy.claudeIdleMs <= 0) {
      log.info('Idle reaper disabled (both windows 0)', { namespace: 'agent' });
      return;
    }
    if (this.config.sweepMs <= 0) {
      log.info('Idle reaper disabled (sweep interval 0)', { namespace: 'agent' });
      return;
    }
    // Dedupe across bun --watch reloads: a fresh module instance stops the
    // previous one's schedule so we never run two sweeps in parallel.
    globalThis.__funnyIdleReaperSchedule?.stop();

    // Sequential schedule: a sweep slowed by a hanging kill never overlaps the next.
    this.schedule = scheduleRepeating(() => this.sweep(), this.config.sweepMs, {
      unref: true,
      onError: (err) =>
        log.error('Idle reaper sweep failed', {
          namespace: 'agent',
          error: errorMessage(err),
        }),
    });
    globalThis.__funnyIdleReaperSchedule = this.schedule;

    log.info('Idle reaper started', {
      namespace: 'agent',
      defaultIdleMs: this.config.policy.defaultIdleMs,
      claudeIdleMs: this.config.policy.claudeIdleMs,
      sweepMs: this.config.sweepMs,
    });
  }

  stop(): void {
    if (!this.schedule) return;
    this.schedule.stop();
    if (globalThis.__funnyIdleReaperSchedule === this.schedule) {
      globalThis.__funnyIdleReaperSchedule = undefined;
    }
    this.schedule = null;
  }

  /** Run a single sweep. Exposed for tests. */
  async sweep(): Promise<void> {
    const candidates = this.orchestrator.getIdleCandidates(Date.now(), this.config.policy);
    for (const threadId of candidates) {
      // Re-check idleness immediately before killing: a follow-up may have
      // arrived (refreshing activity / clearing the terminal result) between
      // candidate selection and now, in which case we must not reap.
      const stillIdle = this.orchestrator.getIdleCandidates(Date.now(), this.config.policy);
      if (!stillIdle.includes(threadId)) continue;
      try {
        await this.orchestrator.reapIdleAgent(threadId);
      } catch (err) {
        log.error('Idle reap failed', {
          namespace: 'agent',
          threadId,
          error: errorMessage(err),
        });
      }
    }
  }
}

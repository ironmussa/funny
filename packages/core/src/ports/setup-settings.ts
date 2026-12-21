/**
 * The `.funny.json` `setup` settings and `postCreate` commands, read once
 * (openspec worktree-setup-queue, D2). A value outside its range, or of the
 * wrong type, falls back to its default: a bad `setup` must not drop the rest
 * of the file.
 */
import type { FunnyProjectConfig } from '@funny/shared';
import { normalizePostCreateEntry, SETUP_RANGES } from '@funny/shared/funny-config-schema';
import { z } from 'zod';

/** The queue a `postCreate` command waits in unless it names another. */
export const SETUP_QUEUE = 'setup';
/** The queue `funny_run_checks` waits in. */
export const CHECKS_QUEUE = 'checks';

export interface SetupSettings {
  /** Limit of the `setup` queue. */
  concurrency: number;
  timeoutMs: number;
  retries: number;
  /** Limits of named queues, valid entries only. */
  queues: Readonly<Record<string, number>>;
}

export interface PostCreateCommand {
  cmd: string;
  queue: string;
}

const DEFAULTS = {
  concurrency: SETUP_RANGES.concurrency.default,
  timeoutMs: SETUP_RANGES.timeoutMs.default,
  retries: SETUP_RANGES.retries.default,
  checks: 2,
  otherQueue: 1,
};
const range = (r: { min: number; max: number }) => [r.min, r.max] as const;
const LIMIT_RANGE = range(SETUP_RANGES.queueLimit);

function inRange(
  value: number | undefined,
  [min, max]: readonly [number, number],
  fallback: number,
): number {
  const parsed = z.number().int().min(min).max(max).safeParse(value);
  return parsed.success ? parsed.data : fallback;
}

export function resolveSetupSettings(config: FunnyProjectConfig | null | undefined): SetupSettings {
  const setup = config?.setup;
  const queues: Record<string, number> = {};
  for (const [name, limit] of Object.entries(setup?.queues ?? {})) {
    const valid = inRange(limit, LIMIT_RANGE, 0);
    if (name.trim() && valid > 0) queues[name.trim()] = valid;
  }
  return {
    concurrency: inRange(setup?.concurrency, range(SETUP_RANGES.concurrency), DEFAULTS.concurrency),
    timeoutMs: inRange(setup?.timeoutMs, range(SETUP_RANGES.timeoutMs), DEFAULTS.timeoutMs),
    retries: inRange(setup?.retries, range(SETUP_RANGES.retries), DEFAULTS.retries),
    queues,
  };
}

/** How many commands of `queue` run at once per project. */
export function queueLimit(settings: SetupSettings, queue: string): number {
  if (queue === SETUP_QUEUE) return settings.concurrency;
  return settings.queues[queue] ?? (queue === CHECKS_QUEUE ? DEFAULTS.checks : DEFAULTS.otherQueue);
}

/** The `postCreate` commands with their queues; blank commands are skipped. */
export function postCreateCommands(
  config: FunnyProjectConfig | null | undefined,
): PostCreateCommand[] {
  const commands: PostCreateCommand[] = [];
  for (const entry of config?.postCreate ?? []) {
    const { cmd, queue } = normalizePostCreateEntry(entry);
    if (!cmd.trim()) continue;
    commands.push({ cmd, queue: queue?.trim() || SETUP_QUEUE });
  }
  return commands;
}

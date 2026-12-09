/**
 * @domain subdomain: Jobs
 * @domain subdomain-type: supporting
 * @domain type: util
 * @domain layer: application
 *
 * When a running background job reports to its agent, and what it says.
 *
 * A job used to speak once, when it ended. An agent that launched a 30-minute
 * command whose work was failing in a loop learned nothing until the command
 * gave up. A running job now reports ("checks in") while it runs, when there
 * is something to decide:
 *
 * - `quiet`: once per silence, when it has printed nothing for a while;
 * - `pattern`: at once, when new output matches the expression the agent gave;
 * - `interval`: only when the agent asked for a schedule, which starts at the
 *   policy's first delay and doubles.
 *
 * A job that prints and matches nothing wakes nobody until it ends: the thread
 * shows its output to the user meanwhile (the client's command-waiting line), and
 * an agent woken to say "still running" is a turn spent on nothing.
 *
 * Every provider gets the same reports: they are follow-ups funny sends, not a
 * feature of the agent's own background execution.
 *
 * Pure: the job manager reads the clock, the log and the stored progress.
 */

import type { Job } from '@funny/shared';
import { z } from 'zod';

/** A scheduled report is never further than this from the one before. */
const MAX_INTERVAL_MINUTES = 30;
/** Reports of one job. A job that outlives them still reports its end. */
export const MAX_CHECK_INS = 12;
/** Two reports are at least this far apart, whatever their reasons. */
const MIN_GAP_MS = 60_000;

/** No scheduled report unless the agent asks for one. */
export const DEFAULT_FIRST_MINUTES = 0;
export const DEFAULT_QUIET_MINUTES = 5;

export const checkInPolicySchema = z.object({
  /** Minutes until the first scheduled report, each later one twice as long; 0 schedules none. */
  firstMinutes: z.number().nonnegative(),
  /** Minutes without output reported once per silence; 0 never reports a silence. */
  quietMinutes: z.number().nonnegative(),
  /** Source of a case-insensitive regular expression; new output matching it is reported at once. */
  pattern: z.string().optional(),
});
export type CheckInPolicy = z.infer<typeof checkInPolicySchema>;

/** What a job's directory remembers of its reports, so a runner restart repeats none. */
export const checkInRecordSchema = z.object({
  /** Null for a job that reports only its end. */
  policy: checkInPolicySchema.nullable(),
  /** Reports sent. */
  reports: z.number().int().nonnegative(),
  /** Bytes of the log the agent has been shown. */
  reportedBytes: z.number().int().nonnegative(),
});
export type CheckInRecord = z.infer<typeof checkInRecordSchema>;

export const DEFAULT_CHECK_IN_POLICY: CheckInPolicy = {
  firstMinutes: DEFAULT_FIRST_MINUTES,
  quietMinutes: DEFAULT_QUIET_MINUTES,
};

/** What the scanner knows of a running job between scans. Rebuilt after a restart. */
export interface CheckInWatch {
  /** When the agent last heard of the job: its launch, a report, or the agent's own turn. */
  heardAt: number;
  /** Size of the log at the last scan, and when it last changed. */
  seenBytes: number;
  grewAt: number;
  /** The current silence was already reported, or shown in another report. */
  quietReported: boolean;
}

export type CheckInReason = 'interval' | 'quiet' | 'pattern';

export function newWatch(now: number, logBytes: number): CheckInWatch {
  return { heardAt: now, seenBytes: logBytes, grewAt: now, quietReported: false };
}

/**
 * The watch after one scan. An agent in a turn can read the log itself, so its
 * turn counts as hearing of the job: reports are measured from the turn's end.
 */
export function observe(
  watch: CheckInWatch,
  scan: { now: number; logBytes: number; agentRunning: boolean },
): CheckInWatch {
  const grew = scan.logBytes !== watch.seenBytes;
  return {
    heardAt: scan.agentRunning ? scan.now : watch.heardAt,
    seenBytes: scan.logBytes,
    grewAt: grew ? scan.now : watch.grewAt,
    quietReported: grew ? false : watch.quietReported,
  };
}

/** Minutes between the report numbered `reports` (0 is the first) and what came before it. */
export function intervalMinutes(policy: CheckInPolicy, reports: number): number {
  return Math.min(policy.firstMinutes * 2 ** reports, MAX_INTERVAL_MINUTES);
}

/** The expression of a policy's pattern, or null when it has none or it does not compile. */
export function compilePattern(pattern: string | undefined): RegExp | null {
  if (!pattern) return null;
  try {
    return new RegExp(pattern, 'i');
  } catch {
    return null;
  }
}

/**
 * Why a running job reports now, or null when it does not. `unreported` is the
 * output the agent has not been shown; the caller asks only while no turn is
 * open, since a report starts one.
 */
export function dueCheckIn(
  record: Pick<CheckInRecord, 'reports'> & { policy: CheckInPolicy },
  watch: CheckInWatch,
  now: number,
  unreported: string,
): CheckInReason | null {
  if (record.reports >= MAX_CHECK_INS) return null;
  const sinceHeard = now - watch.heardAt;
  if (sinceHeard < MIN_GAP_MS) return null;

  const { policy } = record;
  if (compilePattern(policy.pattern)?.test(unreported)) return 'pattern';

  const quietMs = policy.quietMinutes * 60_000;
  const silentFor = now - Math.max(watch.grewAt, watch.heardAt);
  if (quietMs > 0 && !watch.quietReported && silentFor >= quietMs) return 'quiet';

  const scheduled = policy.firstMinutes > 0;
  if (scheduled && sinceHeard >= intervalMinutes(policy, record.reports) * 60_000)
    return 'interval';
  return null;
}

function minutes(ms: number): string {
  const whole = Math.max(1, Math.round(ms / 60_000));
  return `${whole} min`;
}

function reasonSentence(reason: CheckInReason, policy: CheckInPolicy): string {
  switch (reason) {
    case 'pattern':
      return `Its new output matches /${policy.pattern}/.`;
    case 'quiet':
      return `It has printed nothing for ${policy.quietMinutes} min.`;
    case 'interval':
      return 'This is a scheduled report.';
  }
}

/** The follow-up that reports a running job to its agent. */
export function renderCheckIn(args: {
  job: Pick<Job, 'id' | 'label' | 'command' | 'logPath'>;
  reason: CheckInReason;
  policy: CheckInPolicy;
  /** Time since the job started. */
  elapsedMs: number;
  /** The output since the last report, already cut to its tail; empty when there is none. */
  output: string;
  /** Reports sent, this one included. */
  reports: number;
}): string {
  const { job, reason, policy, elapsedMs, output, reports } = args;
  const name = job.label ? `"${job.label}"` : job.id;
  const next =
    reports >= MAX_CHECK_INS
      ? 'This is its last report before it ends.'
      : policy.firstMinutes > 0
        ? `funny reports again in about ${intervalMinutes(policy, reports)} min, and when it ends.`
        : 'funny wakes you again only for news of it, and when it ends.';
  return (
    `⏳ Command ${name} is still running after ${minutes(elapsedMs)}. ` +
    `${reasonSentence(reason, policy)}\n\n` +
    `Command: ${job.command}\n\n` +
    `Output since you last heard of it:\n${output || '(none)'}\n\n` +
    `Full log: ${job.logPath}\n\n` +
    `If it is going well, end your turn without writing anything (the user sees this ` +
    `output in the thread): ${next} ` +
    `If it is stuck or failing, look at what it works on, and stop it with ` +
    `funny_stop_command (commandId ${job.id}) before you change approach. Do not launch it again while it runs.`
  );
}

/**
 * One card per `funny_run_command` job in the thread's stream.
 *
 * A job used to show up to three times: the agent's launch (`funny ·
 * Command launched`), the `Command` card the runtime adds for each report and
 * for the job's end, and the agent's own `sleep … ; cat <log>` Bash calls when
 * it polled the log instead of waiting to be woken. The launch card becomes the
 * job's `Command` card, carrying the latest report or end; those reports and
 * the agent's log polls are left out of the stream. A report whose launch is
 * not in the loaded messages (an older page) keeps its own card.
 */

import { isJsonObject, type JsonObject, type JsonValue } from '@funny/shared/json';

/** The launch tool, and its name in threads from before the rename. */
const LAUNCH_TOOLS = new Set(['mcp__funny__funny_run_command', 'mcp__funny__funny_spawn']);
/** The runtime's report / end card, and its name in older threads. */
const JOB_CARD_TOOLS = new Set(['Command', 'Background']);

/** `Launched command "x" (id <jobId>, pid 1)…`, raw or inside the MCP result envelope. */
const LAUNCH_ID = /Launched command [^\n]*?\(id ([\w-]+),/;

/** Commands that only wait or read: a Bash made of these does nothing but look at a log. */
const READ_ONLY_COMMANDS = new Set(['sleep', 'cat', 'tail', 'head', 'wc', 'grep', 'echo', 'ls']);

/** The fields of a stream tool call this module reads (`threads.get`'s tool calls). */
export interface StreamToolCall {
  id: string;
  name: string;
  input?: string | JsonObject;
  output?: string;
  author?: string;
  timestamp?: string;
}

function isString(value: JsonValue | undefined): value is string {
  return typeof value === 'string';
}

function parseInput(input: StreamToolCall['input']): JsonObject {
  if (input === undefined) return {};
  if (!isString(input)) return input;
  try {
    const parsed: JsonValue = JSON.parse(input);
    return isJsonObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** The job a launch call started; null for another call or a launch that failed. */
export function launchedJobId(tc: Pick<StreamToolCall, 'name' | 'output'>): string | null {
  if (!LAUNCH_TOOLS.has(tc.name) || !tc.output) return null;
  return LAUNCH_ID.exec(tc.output)?.[1] ?? null;
}

/** The job a runtime report / end card is about; null for any other call. */
function reportedJobId(tc: Pick<StreamToolCall, 'name' | 'input'>): string | null {
  if (!JOB_CARD_TOOLS.has(tc.name)) return null;
  const jobId = parseInput(tc.input).jobId;
  return isString(jobId) && jobId ? jobId : null;
}

/**
 * Whether a Bash call only waited for or read the log of one of `jobIds`: it
 * names the job (its log is `<jobs dir>/<id>/log`) and runs nothing but
 * `sleep`, `cat`, `tail` and the like. Anything else it runs keeps it shown.
 */
export function isJobLogPoll(
  tc: Pick<StreamToolCall, 'name' | 'input'>,
  jobIds: Set<string>,
): boolean {
  if (tc.name !== 'Bash' || jobIds.size === 0) return false;
  const command = parseInput(tc.input).command;
  if (!isString(command)) return false;
  if (![...jobIds].some((id) => command.includes(`/${id}/`) || command.includes(`/${id} `))) {
    return false;
  }
  // `$(…)`, backticks and redirections could do anything: keep those shown.
  if (/[`$<>]/.test(command.replace(/2>&1|2>\/dev\/null/g, ''))) return false;
  return command
    .split(/;|&&|\|\||\|/)
    .map((segment) => segment.trim())
    .filter(Boolean)
    .every((segment) => READ_ONLY_COMMANDS.has(segment.split(/\s+/)[0]));
}

interface JobCardFold {
  /** Launch calls shown as their job's card, keyed by the launch call. */
  replaced: Map<StreamToolCall, StreamToolCall>;
  /** Calls left out of the stream: reports shown on their launch, log polls. */
  hidden: Set<StreamToolCall>;
}

/** The derived card of a launch, kept while its launch and latest report are the same objects. */
interface CachedCard {
  report: StreamToolCall | undefined;
  output: string | undefined;
  timestamp: string | undefined;
  card: StreamToolCall;
}
const derivedCache = new WeakMap<StreamToolCall, CachedCard>();

function runningJobInput(launch: StreamToolCall): JsonObject {
  const launchInput = parseInput(launch.input);
  return {
    jobId: launchedJobId(launch),
    command: launchInput.command ?? null,
    cwd: launchInput.cwd ?? null,
    label: launchInput.label ?? null,
    status: 'running',
    exitCode: null,
  };
}

/** The card derived before, while its report, output and time are the same. */
function cachedCard(
  launch: StreamToolCall,
  report: StreamToolCall | undefined,
  timestamp: string | undefined,
): StreamToolCall | undefined {
  const cached = derivedCache.get(launch);
  if (!cached || cached.report !== report) return undefined;
  if (cached.output !== report?.output || cached.timestamp !== timestamp) return undefined;
  return cached.card;
}

function jobCard(
  launch: StreamToolCall,
  report: StreamToolCall | undefined,
  fallbackTimestamp: string | undefined,
): StreamToolCall {
  const timestamp = launch.timestamp ?? fallbackTimestamp;
  const cached = cachedCard(launch, report, timestamp);
  if (cached) return cached;
  const input: JsonObject = report ? parseInput(report.input) : runningJobInput(launch);
  // The launch's id and time keep the row where it was; the output is the
  // report's (a log tail, never truncated: the launch's id would load the
  // launch's own output).
  const card: StreamToolCall = {
    id: launch.id,
    timestamp,
    author: launch.author,
    name: 'Command',
    input: JSON.stringify(input),
    output: report?.output,
  };
  derivedCache.set(launch, { report, output: report?.output, timestamp, card });
  return card;
}

function collectJobToolCalls(
  messages: readonly { timestamp?: string; toolCalls?: StreamToolCall[] }[],
) {
  const launches = new Map<string, { tc: StreamToolCall; messageTimestamp?: string }>();
  const reports = new Map<string, StreamToolCall>();
  const reportCalls: Array<{ jobId: string; tc: StreamToolCall }> = [];
  const polls: StreamToolCall[] = [];
  for (const msg of messages) {
    for (const tc of msg.toolCalls ?? []) {
      const launched = launchedJobId(tc);
      if (launched) {
        launches.set(launched, { tc, messageTimestamp: msg.timestamp });
      } else {
        const reported = reportedJobId(tc);
        if (reported) {
          reports.set(reported, tc);
          reportCalls.push({ jobId: reported, tc });
        } else if (tc.name === 'Bash') {
          polls.push(tc);
        }
      }
    }
  }
  return { launches, reports, reportCalls, polls };
}

/** How the stream shows the thread's `funny_run_command` jobs (see the module comment). */
export function foldCommandJobCards(
  messages: readonly { timestamp?: string; toolCalls?: StreamToolCall[] }[],
): JobCardFold {
  const { launches, reports, reportCalls, polls } = collectJobToolCalls(messages);
  const replaced = new Map<StreamToolCall, StreamToolCall>();
  const hidden = new Set<StreamToolCall>();
  if (launches.size === 0) return { replaced, hidden };

  for (const [jobId, { tc: launch, messageTimestamp }] of launches) {
    replaced.set(launch, jobCard(launch, reports.get(jobId), messageTimestamp));
  }
  for (const { jobId, tc } of reportCalls) {
    if (launches.has(jobId)) hidden.add(tc);
  }
  const jobIds = new Set(launches.keys());
  for (const tc of polls) {
    if (isJobLogPoll(tc, jobIds)) hidden.add(tc);
  }
  return { replaced, hidden };
}

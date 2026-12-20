import { stripAnsi } from '@funny/shared/lib/ansi';
import type { QueryClient } from '@tanstack/query-core';

import { jobsApi } from '@/lib/api/jobs';

import { unwrapResult, type QueryStatusView } from '../query-client';

/**
 * The last line a running job printed, as one shared `QueryClient` query per
 * job, refetched while a component reads it. It is what the thread shows of a
 * background command between the agent's turns (`CommandWaiting`): the
 * agent is asleep, so nothing else tells the user the command is alive.
 */

/** How much of the log's end is read to find its last line. */
const TAIL_BYTES = 4096;
/** A running job's log grows without an event: poll it. */
const POLL_MS = 5_000;
/** The slowest poll of a job that prints nothing. */
const MAX_POLL_MS = 30_000;

/**
 * How long to wait before the next read: `POLL_MS` while the log grows, twice
 * as long after each read that found it unchanged (5 s, 10 s, 20 s, 30 s). A
 * command that sits silent for minutes (a build step, a server waiting for
 * requests) is not read every 5 seconds for a line that does not change.
 */
export function jobLogPollMs(unchangedReads: number): number {
  return Math.min(POLL_MS * 2 ** Math.max(0, unchangedReads), MAX_POLL_MS);
}

export interface JobLastLine {
  /** Size of the log when it was read: the next read starts near it. */
  size: number;
  /** The last non-blank line, without colors; null for a log with none. */
  line: string | null;
  /** Reads in a row that found the log the size it was. */
  unchangedReads: number;
}

/**
 * The last non-blank line of `text` as a terminal would show it: a progress
 * bar repaints one line with carriage returns, and only its last state counts.
 */
export function lastOutputLine(text: string): string | null {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const raw = lines[i];
    const shown = stripAnsi(raw.slice(raw.lastIndexOf('\r') + 1)).trim();
    if (shown) return shown;
  }
  return null;
}

/** Reads the end of the log. `previous` is what the read before this one found. */
async function readJobLastLine(
  jobId: string,
  previous: JobLastLine | undefined,
): Promise<JobLastLine> {
  const knownSize = previous?.size ?? 0;
  const from = (size: number) => Math.max(0, size - TAIL_BYTES);
  let chunk = await unwrapResult(jobsApi.readLog(jobId, from(knownSize)));
  // The log grew by more than one read holds: read its end instead.
  if (chunk.offset < chunk.size) {
    chunk = await unwrapResult(jobsApi.readLog(jobId, from(chunk.size)));
  }
  const unchanged = previous !== undefined && chunk.size === previous.size;
  return {
    size: chunk.size,
    line: lastOutputLine(chunk.output),
    unchangedReads: unchanged ? previous.unchangedReads + 1 : 0,
  };
}

export function jobLastLineQuery(jobId: string) {
  const queryKey = ['job-last-line', jobId] as const;
  return {
    queryKey,
    queryFn: ({ client }: { client: QueryClient }): Promise<JobLastLine> =>
      readJobLastLine(jobId, client.getQueryData<JobLastLine>(queryKey)),
    staleTime: 0,
    refetchInterval: (query: QueryStatusView) =>
      // SAFETY: this key's data is only ever written by the queryFn above.
      jobLogPollMs((query.state.data as JobLastLine | undefined)?.unchangedReads ?? 0),
  };
}

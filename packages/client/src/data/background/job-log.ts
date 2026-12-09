import { stripAnsi } from '@funny/shared/lib/ansi';
import type { QueryClient } from '@tanstack/query-core';

import { jobsApi } from '@/lib/api/jobs';

import { unwrapResult } from '../query-client';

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

export interface JobLastLine {
  /** Size of the log when it was read: the next read starts near it. */
  size: number;
  /** The last non-blank line, without colors; null for a log with none. */
  line: string | null;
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

/** Reads the end of the log. `knownSize` is its size at the previous read. */
async function readJobLastLine(jobId: string, knownSize: number): Promise<JobLastLine> {
  const from = (size: number) => Math.max(0, size - TAIL_BYTES);
  let chunk = await unwrapResult(jobsApi.readLog(jobId, from(knownSize)));
  // The log grew by more than one read holds: read its end instead.
  if (chunk.offset < chunk.size) {
    chunk = await unwrapResult(jobsApi.readLog(jobId, from(chunk.size)));
  }
  return { size: chunk.size, line: lastOutputLine(chunk.output) };
}

export function jobLastLineQuery(jobId: string) {
  const queryKey = ['job-last-line', jobId] as const;
  return {
    queryKey,
    queryFn: ({ client }: { client: QueryClient }): Promise<JobLastLine> =>
      readJobLastLine(jobId, client.getQueryData<JobLastLine>(queryKey)?.size ?? 0),
    staleTime: 0,
    refetchInterval: POLL_MS,
  };
}

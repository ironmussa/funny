import type { Job, JobLogChunk, JobStatus } from '@funny/shared';

import { request } from './_core';
import { trpc, trpcCall } from './_trpc';

export const jobsApi = {
  listJobs: () => trpcCall(() => trpc.jobs.list.query()),
  // Cancel and log reads stay REST: the server proxies them to the runner that
  // owns the process and its logfile.
  cancelJob: (id: string) =>
    request<{ ok: boolean; status?: JobStatus }>(`/jobs/${id}/cancel`, { method: 'POST' }),
  /** Stop waiting for a running command: it keeps running as a service. */
  releaseJob: (id: string) =>
    request<{ ok: boolean; job: Job }>(`/jobs/${id}/release`, { method: 'POST' }),
  readLog: (id: string, offset = 0) =>
    request<JobLogChunk>(`/jobs/${id}/log?offset=${encodeURIComponent(String(offset))}`),
};

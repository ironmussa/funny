import type { JsonObject, JsonValue } from '@funny/shared/json';
import type { ReactNode } from 'react';

import { useJobsById } from '@/data/background/hooks';

import { CommandCard } from './CommandCard';

/**
 * A `Command` card still saying `running`: a launch whose job has not reported
 * yet (`lib/command-job-cards.ts`). The job's live row gives its state, so a
 * job the user stopped, which adds no end card, does not stay running.
 */
function LiveJobCommandCard({
  jobId,
  parsed,
  ...rest
}: { jobId: string } & Parameters<typeof CommandCard>[0]) {
  const job = useJobsById()[jobId];
  const live: JsonObject = job ? { ...parsed, status: job.status, exitCode: job.exitCode } : parsed;
  return <CommandCard parsed={live} {...rest} />;
}

function isJobId(value: JsonValue | undefined): value is string {
  return typeof value === 'string' && value !== '';
}

/** A job's `Command` card: live while it says `running`, else as recorded. */
export function JobCommandCard(props: Parameters<typeof CommandCard>[0]): ReactNode {
  const { jobId, status } = props.parsed;
  if (status === 'running' && isJobId(jobId)) {
    return <LiveJobCommandCard jobId={jobId} {...props} />;
  }
  return <CommandCard {...props} />;
}

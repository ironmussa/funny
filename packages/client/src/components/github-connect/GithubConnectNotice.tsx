/**
 * Connect GitHub where a project needs it: a sandbox, the issue factory, a
 * thread without access. Shows nothing while the step is unknown, once GitHub
 * is ready, and for a project whose repository is not on GitHub.
 */
import type { ReactNode } from 'react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { cn } from '@/lib/utils';

import { GithubStep } from './GithubStep';
import { useGithubStep } from './use-github-step';

export function GithubConnectNotice({
  projectId,
  returnTo,
  className,
  ready = null,
}: {
  projectId: string;
  returnTo?: string;
  /** What to show once GitHub is ready; nothing by default. */
  ready?: ReactNode;
  className?: string;
}) {
  const { data: status } = useGithubStep(projectId);
  if (!status?.repo) return null;
  if (status.step === 'ready') return ready;
  return (
    <Alert className={cn('w-auto', className)} data-testid="github-connect-notice">
      <AlertDescription>
        <GithubStep status={status} projectId={projectId} returnTo={returnTo} />
      </AlertDescription>
    </Alert>
  );
}

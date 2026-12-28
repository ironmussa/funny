import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/loading-state';
import { useProjectRemoteCheck } from '@/data/projects/hooks';
import { useGitHubProjectId } from '@/hooks/use-github-project-id';

function RemoteCheck({
  projectId,
  visible,
  children,
}: {
  projectId: string;
  visible?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { remoteUrl, error, checkAgain } = useProjectRemoteCheck(projectId, !!visible);

  if (remoteUrl) return children;
  if (remoteUrl === undefined && !error) {
    if (!visible) return null;
    return <LoadingState label={t('github.checkingRemote', 'Checking project remote…')} />;
  }
  return (
    <EmptyState
      testId="github-remote-unavailable"
      title={
        error
          ? t('github.remoteCheckFailed', 'Could not check the project remote')
          : t('github.noRemote', 'This project has no GitHub remote configured')
      }
      description={
        error ??
        t(
          'github.noRemoteDescription',
          'Configure an origin remote to view pull requests and issues.',
        )
      }
      action={
        <Button
          variant="outline"
          size="sm"
          data-testid="github-remote-check-again"
          onClick={checkAgain}
        >
          {t('github.checkAgain', 'Check again')}
        </Button>
      }
    />
  );
}

/** Mount GitHub queries only after checking the selected project's remote. */
export function GitHubProjectGate({
  visible,
  children,
}: {
  visible?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const projectId = useGitHubProjectId();
  if (!projectId) {
    return (
      <EmptyState title={t('github.selectProject', 'Select a project to view GitHub activity')} />
    );
  }
  return (
    <RemoteCheck key={projectId} projectId={projectId} visible={visible}>
      {children}
    </RemoteCheck>
  );
}

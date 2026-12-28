import type { DeleteIssuesResult } from '@funny/shared/contracts/github-issues';
import type { TFunction } from 'i18next';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { IssueChip } from '@/components/IssueChip';
import { RefText } from '@/components/RefText';
import { toast } from '@/components/ui/toast';
import { useProjectGitHubRepoUrl } from '@/data/projects/hooks';
import { api } from '@/lib/api';
import { createClientLogger } from '@/lib/client-logger';
import { toastError } from '@/lib/toast-error';

const log = createClientLogger('issues-delete');

function reportDelete(t: TFunction, result: DeleteIssuesResult): void {
  if (result.deleted.length > 0) {
    toast.success(t('issues.deleted', { count: result.deleted.length }));
  }
  for (const failure of result.failed) {
    toast.error(
      t('issues.deleteFailed', {
        number: failure.issueNumber,
        message: failure.message,
      }),
    );
  }
}

/** Asks before deleting issues on GitHub for good, deletes them and says what happened. */
export function IssuesDeleteDialog({
  projectId,
  issueNumbers,
  open,
  onOpenChange,
  onDeleted,
}: {
  projectId: string;
  issueNumbers: number[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The issues GitHub deleted. */
  onDeleted: (deleted: number[]) => void;
}) {
  const { t } = useTranslation();
  const [deleting, setDeleting] = useState(false);
  const repoUrl = useProjectGitHubRepoUrl(projectId);
  const done = () => {
    setDeleting(false);
    onOpenChange(false);
  };
  const remove = () => {
    setDeleting(true);
    void api.githubDeleteIssues(projectId, issueNumbers).match(
      (result) => {
        done();
        if (result.failed.length > 0) {
          log.warn('some issues were not deleted', { projectId, failed: result.failed.length });
        }
        reportDelete(t, result);
        onDeleted(result.deleted);
      },
      (error) => {
        done();
        toastError(error, 'issues');
      },
    );
  };
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('issues.deleteTitle', { count: issueNumbers.length })}
      description={
        <RefText
          text={t('issues.deleteDesc', { issues: issueNumbers.map((n) => `#${n}`).join(', ') })}
          refs={issueNumbers.map((number) => ({
            text: `#${number}`,
            chip: (
              <IssueChip
                number={number}
                githubUrl={repoUrl && `${repoUrl}/issues/${number}`}
                showStateIcon={false}
                data-testid={`issues-delete-${number}`}
              />
            ),
          }))}
        />
      }
      warning={t('issues.deleteWarning')}
      cancelLabel={t('common.cancel', 'Cancel')}
      confirmLabel={t('issues.delete')}
      loading={deleting}
      onCancel={() => onOpenChange(false)}
      onConfirm={remove}
    />
  );
}

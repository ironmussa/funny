/**
 * The actions GitHub's issue list offers on a selection: mark as open,
 * completed or not planned, add a label, assign someone.
 */
import type { IssueFilterOptions } from '@funny/shared';
import type { IssueBulkAction, IssueBulkResult } from '@funny/shared/contracts/github-issues';
import type { TFunction } from 'i18next';
import { ChevronDown, CircleCheck, CircleDot, CircleSlash } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { BulkLabelAndAssign } from '@/components/BulkLabelAndAssign';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { toast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { createClientLogger } from '@/lib/client-logger';
import { toastError } from '@/lib/toast-error';

const log = createClientLogger('issues-bulk');

function reportBulk(t: TFunction, result: IssueBulkResult): void {
  if (result.updated.length > 0) {
    toast.success(t('issues.updated', { count: result.updated.length }));
  }
  for (const { issueNumber, message } of result.failed) {
    toast.error(t('issues.updateFailed', { number: issueNumber, message }));
  }
}

export function IssuesBulkActions({
  projectId,
  selected,
  options,
  onUpdated,
}: {
  projectId: string;
  selected: number[];
  /** The repository's labels and assignable users (the filters' options). */
  options: IssueFilterOptions | null;
  /**
   * GitHub answered: the list is read again. The selection stays, so another
   * field can be set on the same issues.
   */
  onUpdated: () => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);

  const run = (action: IssueBulkAction) => {
    setBusy(true);
    void api.githubBulkIssues(projectId, selected, action).match(
      (result) => {
        setBusy(false);
        if (result.failed.length > 0) {
          log.warn('some issues were not updated', {
            projectId,
            action: action.kind,
            failed: result.failed.length,
          });
        }
        reportBulk(t, result);
        onUpdated();
      },
      (error) => {
        setBusy(false);
        toastError(error, 'issues');
      },
    );
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="muted" size="xs" disabled={busy} data-testid="issues-bulk-mark-as">
            {t('review.pullRequests.bulk.markAs', 'Mark as')}
            <ChevronDown className="icon-xs opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem
            onClick={() => run({ kind: 'reopen' })}
            data-testid="issues-bulk-reopen"
          >
            <CircleDot />
            {t('issues.markOpen', 'Open')}
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => run({ kind: 'close', reason: 'completed' })}
            data-testid="issues-bulk-completed"
          >
            <CircleCheck />
            {t('issues.markCompleted', 'Completed')}
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => run({ kind: 'close', reason: 'not_planned' })}
            data-testid="issues-bulk-not-planned"
          >
            <CircleSlash />
            {t('issues.markNotPlanned', 'Not planned')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <BulkLabelAndAssign
        options={options}
        busy={busy}
        onLabel={(label) => run({ kind: 'add-labels', labels: [label] })}
        onAssign={(login) => run({ kind: 'add-assignees', assignees: [login] })}
        testIdPrefix="issues-bulk"
      />
    </>
  );
}

/**
 * The row that takes the filters' place above the pull requests while some
 * are selected, with the actions GitHub's pull request list offers on a
 * selection: mark as open or closed, add a label, assign someone.
 */
import type { PRFilterOptions } from '@funny/shared';
import type { PRBulkAction, PRBulkResult } from '@funny/shared/contracts/github-prs';
import type { TFunction } from 'i18next';
import { ChevronDown, CircleDot, GitPullRequestClosed } from 'lucide-react';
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

const log = createClientLogger('prs-selection');

function reportBulk(t: TFunction, result: PRBulkResult): void {
  if (result.updated.length > 0) {
    toast.success(
      t('review.pullRequests.bulk.updated', {
        count: result.updated.length,
        defaultValue: '{{count}} pull requests updated',
      }),
    );
  }
  for (const failure of result.failed) {
    toast.error(
      t('review.pullRequests.bulk.failed', {
        number: failure.prNumber,
        message: failure.message,
        defaultValue: '#{{number}}: {{message}}',
      }),
    );
  }
}

export function PRsSelectionBar({
  projectId,
  selected,
  options,
  onDone,
}: {
  projectId: string;
  selected: number[];
  /** The repository's labels and assignable users (the filters' options). */
  options: PRFilterOptions | null;
  /** GitHub answered: the list is read again and the selection cleared. */
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);

  const run = (action: PRBulkAction) => {
    setBusy(true);
    void api.githubBulkPRs(projectId, selected, action).match(
      (result) => {
        setBusy(false);
        if (result.failed.length > 0) {
          log.warn('some pull requests were not updated', {
            projectId,
            action: action.kind,
            failed: result.failed.length,
          });
        }
        reportBulk(t, result);
        onDone();
      },
      (error) => {
        setBusy(false);
        toastError(error, 'pull-requests');
      },
    );
  };

  return (
    <div
      // Takes the filters' place on the line of the select-all checkbox, which says how many are selected.
      className="flex min-w-0 items-center gap-1.5 overflow-x-auto text-xs *:shrink-0"
      data-testid="prs-selection-bar"
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="muted" size="xs" disabled={busy} data-testid="prs-bulk-mark-as">
            {t('review.pullRequests.bulk.markAs', 'Mark as')}
            <ChevronDown className="icon-xs opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem onClick={() => run({ kind: 'reopen' })} data-testid="prs-bulk-reopen">
            <CircleDot />
            {t('review.pullRequests.bulk.open', 'Open')}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => run({ kind: 'close' })} data-testid="prs-bulk-close">
            <GitPullRequestClosed />
            {t('review.pullRequests.bulk.closed', 'Closed')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <BulkLabelAndAssign
        options={options}
        busy={busy}
        onLabel={(label) => run({ kind: 'add-labels', labels: [label] })}
        onAssign={(login) => run({ kind: 'add-assignees', assignees: [login] })}
        testIdPrefix="prs-bulk"
      />
    </div>
  );
}

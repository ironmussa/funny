import { SquarePen, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { ListRowMenu } from '@/components/ListRowMenu';
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';

/**
 * The issue row's ⋮ menu: start a thread whose prompt names the issue, and
 * delete it on GitHub. An action the row cannot offer is absent, and so is the
 * menu when none is left.
 */
export function IssueRowMenu({
  issueNumber,
  onCreateThread,
  onDelete,
}: {
  issueNumber: number;
  onCreateThread?: () => void;
  onDelete?: () => void;
}) {
  const { t } = useTranslation();
  if (!onCreateThread && !onDelete) return null;
  return (
    <ListRowMenu testId={`issue-menu-${issueNumber}`}>
      {onCreateThread && (
        <DropdownMenuItem
          onClick={onCreateThread}
          data-testid={`issue-create-thread-${issueNumber}`}
        >
          <SquarePen />
          {t('issues.createThread', 'Create thread')}
        </DropdownMenuItem>
      )}
      {onCreateThread && onDelete && <DropdownMenuSeparator />}
      {onDelete && (
        <DropdownMenuItem
          variant="destructive"
          onClick={onDelete}
          data-testid={`issue-delete-${issueNumber}`}
        >
          <Trash2 />
          {t('issues.delete')}
        </DropdownMenuItem>
      )}
    </ListRowMenu>
  );
}

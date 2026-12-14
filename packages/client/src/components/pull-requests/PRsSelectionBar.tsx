/**
 * The row that takes the filters' place above the pull requests while some
 * are selected, with the actions GitHub's pull request list offers on a
 * selection: mark as open or closed, add a label, assign someone.
 */
import type { PRFilterOptions } from '@funny/shared';
import type { PRBulkAction, PRBulkResult } from '@funny/shared/contracts/github-prs';
import type { TFunction } from 'i18next';
import { ChevronDown, CircleDot, GitPullRequestClosed, Tag, UserPlus } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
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

/** A searchable list that applies the picked value to the selection. */
function BulkPicker({
  icon,
  label,
  searchPlaceholder,
  emptyText,
  options,
  disabled,
  onPick,
  testId,
}: {
  icon: ReactNode;
  label: string;
  searchPlaceholder: string;
  emptyText: string;
  options: string[];
  disabled: boolean;
  onPick: (value: string) => void;
  testId: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="muted" size="xs" disabled={disabled} data-testid={testId}>
          {icon}
          {label}
          <ChevronDown className="icon-xs opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" padding="none" className="w-56">
        <Command
          filter={(value, search) => (value.toLowerCase().includes(search.toLowerCase()) ? 1 : 0)}
        >
          <CommandInput
            placeholder={searchPlaceholder}
            textSize="xs"
            className="h-9"
            data-testid={`${testId}-search`}
          />
          <CommandList>
            <CommandEmpty textSize="xs">{emptyText}</CommandEmpty>
            <CommandGroup>
              {options.map((option) => (
                <CommandItem
                  key={option}
                  value={option}
                  onSelect={() => {
                    setOpen(false);
                    onPick(option);
                  }}
                  textSize="xs"
                  data-testid={`${testId}-option-${option}`}
                >
                  <span className="flex-1 truncate">{option}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export function PRsSelectionBar({
  projectId,
  selected,
  options,
  onDone,
  onClear,
}: {
  projectId: string;
  selected: number[];
  /** The repository's labels and assignable users (the filters' options). */
  options: PRFilterOptions | null;
  /** GitHub answered: the list is read again and the selection cleared. */
  onDone: () => void;
  onClear: () => void;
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
      // Takes the filters' place on the tab's toolbar line.
      className="flex min-w-0 items-center gap-1.5 overflow-x-auto text-xs *:shrink-0"
      data-testid="prs-selection-bar"
    >
      <span className="text-muted-foreground" data-testid="prs-selection-count">
        {t('review.pullRequests.bulk.selected', {
          count: selected.length,
          defaultValue: '{{count}} selected',
        })}
      </span>
      <Button variant="muted" size="xs" onClick={onClear} data-testid="prs-selection-clear">
        {t('issues.clearSelection')}
      </Button>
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
      <BulkPicker
        icon={<Tag className="icon-xs" />}
        label={t('review.pullRequests.bulk.label', 'Label')}
        searchPlaceholder={t('review.pullRequests.filter.searchLabels', 'Search labels…')}
        emptyText={t('review.pullRequests.filter.noLabels', 'No labels')}
        options={options?.labels.map((label) => label.name) ?? []}
        disabled={busy || !options || options.labels.length === 0}
        onPick={(label) => run({ kind: 'add-labels', labels: [label] })}
        testId="prs-bulk-label"
      />
      <BulkPicker
        icon={<UserPlus className="icon-xs" />}
        label={t('review.pullRequests.bulk.assign', 'Assign')}
        searchPlaceholder={t('review.pullRequests.bulk.searchUsers', 'Search people…')}
        emptyText={t('review.pullRequests.bulk.noUsers', 'No one to assign')}
        options={options?.users.map((user) => user.login) ?? []}
        disabled={busy || !options || options.users.length === 0}
        onPick={(login) => run({ kind: 'add-assignees', assignees: [login] })}
        testId="prs-bulk-assign"
      />
    </div>
  );
}

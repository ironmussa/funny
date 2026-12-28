import type { GitHubUserRef } from '@funny/shared';
import { ChevronDown, Tag, UserPlus } from 'lucide-react';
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
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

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
          <CommandInput placeholder={searchPlaceholder} data-testid={`${testId}-search`} />
          <CommandList>
            <CommandEmpty>{emptyText}</CommandEmpty>
            <CommandGroup>
              {options.map((option) => (
                <CommandItem
                  key={option}
                  value={option}
                  onSelect={() => {
                    setOpen(false);
                    onPick(option);
                  }}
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

/**
 * "Label" and "Assign" of a selection bar (issues, pull requests): each adds
 * the picked label or person to everything selected.
 */
export function BulkLabelAndAssign({
  options,
  busy,
  onLabel,
  onAssign,
  testIdPrefix,
}: {
  /** The repository's labels and assignable users (the filters' options). */
  options: { labels: Array<{ name: string }>; users: GitHubUserRef[] } | null;
  busy: boolean;
  onLabel: (label: string) => void;
  onAssign: (login: string) => void;
  testIdPrefix: string;
}) {
  const { t } = useTranslation();
  return (
    <>
      <BulkPicker
        icon={<Tag className="icon-xs" />}
        label={t('review.pullRequests.bulk.label', 'Label')}
        searchPlaceholder={t('review.pullRequests.filter.searchLabels', 'Search labels…')}
        emptyText={t('review.pullRequests.filter.noLabels', 'No labels')}
        options={options?.labels.map((label) => label.name) ?? []}
        disabled={busy || !options || options.labels.length === 0}
        onPick={onLabel}
        testId={`${testIdPrefix}-label`}
      />
      <BulkPicker
        icon={<UserPlus className="icon-xs" />}
        label={t('review.pullRequests.bulk.assign', 'Assign')}
        searchPlaceholder={t('review.pullRequests.bulk.searchUsers', 'Search people…')}
        emptyText={t('review.pullRequests.bulk.noUsers', 'No one to assign')}
        options={options?.users.map((user) => user.login) ?? []}
        disabled={busy || !options || options.users.length === 0}
        onPick={onAssign}
        testId={`${testIdPrefix}-assign`}
      />
    </>
  );
}

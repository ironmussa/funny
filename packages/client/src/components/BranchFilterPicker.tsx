import { ChevronDown, GitBranch } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { FilterButton } from '@/components/ui/filter-button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { WithTooltip } from '@/components/ui/tooltip';
import { useProjectBranchNames } from '@/data/projects/hooks';

/**
 * A toolbar filter that picks one of the project's branches, or every branch,
 * with a search box, like the History tab's branch picker. The pane's own
 * branch is listed first. The branch list is only fetched once the picker opens.
 */
export function BranchFilterPicker({
  projectId,
  value,
  onChange,
  currentBranch,
  allLabel,
  testId,
}: {
  projectId: string | null | undefined;
  /** The picked branch; `null` is every branch. */
  value: string | null;
  onChange: (branch: string | null) => void;
  /** The pane's branch, listed first. */
  currentBranch?: string;
  /** The label of the "every branch" option. */
  allLabel?: string;
  /** `data-testid` of the trigger; the options derive theirs from it. */
  testId: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const fetched = useProjectBranchNames(projectId, open);
  const all = allLabel ?? t('review.actions.allBranches', 'All branches');
  const branches = useMemo(() => {
    const names = new Set<string>();
    if (currentBranch) names.add(currentBranch);
    if (value) names.add(value);
    for (const name of fetched) names.add(name);
    return [...names];
  }, [currentBranch, value, fetched]);

  const pick = (branch: string | null) => {
    onChange(branch);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <WithTooltip label={value ?? all} variant={value ? 'mono' : undefined}>
        <PopoverTrigger asChild>
          <FilterButton data-testid={testId} className="max-w-48">
            <GitBranch className="opacity-70" />
            {value ? (
              <span className="text-foreground truncate font-mono">{value}</span>
            ) : (
              <span className="truncate">{all}</span>
            )}
            <ChevronDown className="opacity-50" />
          </FilterButton>
        </PopoverTrigger>
      </WithTooltip>
      <PopoverContent align="start" padding="none" className="w-[280px]">
        <Command
          filter={(itemValue, search) =>
            itemValue.toLowerCase().includes(search.toLowerCase()) ? 1 : 0
          }
        >
          <CommandInput
            placeholder={t('graph.focusBranchSearch', 'Search branches')}
            data-testid={`${testId}-search`}
          />
          <CommandList>
            <CommandEmpty>{t('graph.noBranches', 'No branches found')}</CommandEmpty>
            <CommandGroup>
              <CommandItem
                value={all}
                onSelect={() => pick(null)}
                checked={value === null}
                data-testid={`${testId}-all`}
              >
                <span className="flex-1 truncate">{all}</span>
              </CommandItem>
              {branches.map((branch) => (
                <CommandItem
                  key={branch}
                  value={branch}
                  onSelect={() => pick(branch)}
                  checked={value === branch}
                  data-testid={`${testId}-option-${branch}`}
                >
                  <span className="flex-1 truncate font-mono">{branch}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

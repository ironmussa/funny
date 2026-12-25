import { ChevronDown, GitBranch, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Checkbox } from '@/components/ui/checkbox';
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
import { useProjectBranchNames } from '@/data/projects/hooks';
import type { GraphFocusQuery } from '@/lib/api/git';

/**
 * Pick the branch the graph is focused on: that branch becomes the trunk on
 * the first lane, with the branches merged into it, and optionally the
 * branches forked from it that are not merged back yet.
 */
export function BranchFocusPicker({
  projectId,
  focus,
  onFocusChange,
}: {
  projectId: string | null | undefined;
  focus: GraphFocusQuery | null;
  onFocusChange: (focus: GraphFocusQuery | null) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const branches = useProjectBranchNames(projectId, open);
  const includePending = focus?.includePending ?? false;

  return (
    <div className="inline-flex items-center">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <FilterButton
            active={!!focus}
            data-testid="graph-focus-branch"
            segment={focus ? 'start' : 'none'}
            className="max-w-[220px]"
          >
            <GitBranch className="opacity-70" />
            {focus ? (
              <span className="truncate font-mono">{focus.branch}</span>
            ) : (
              <span>{t('graph.focusBranch', 'Branch')}</span>
            )}
            <ChevronDown className="opacity-50" />
          </FilterButton>
        </PopoverTrigger>
        <PopoverContent align="start" padding="none" className="w-[280px]">
          <Command
            filter={(value, search) => (value.toLowerCase().includes(search.toLowerCase()) ? 1 : 0)}
          >
            <CommandInput
              placeholder={t('graph.focusBranchSearch', 'Search branches')}
              data-testid="graph-focus-branch-search"
            />
            <CommandList>
              <CommandEmpty>{t('graph.noBranches', 'No branches found')}</CommandEmpty>
              <CommandGroup>
                {branches.map((branch) => (
                  <CommandItem
                    key={branch}
                    value={branch}
                    // Stays open: the option below only shows once a branch is picked.
                    onSelect={() => onFocusChange({ branch, includePending })}
                    checked={focus?.branch === branch}
                    data-testid={`graph-focus-branch-option-${branch}`}
                  >
                    <span className="flex-1 truncate font-mono">{branch}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
          {focus && (
            <label className="text-muted-foreground flex cursor-pointer items-start gap-2 border-t px-3 py-2 text-xs">
              <Checkbox
                checked={includePending}
                onCheckedChange={(checked) => {
                  onFocusChange({ ...focus, includePending: checked === true });
                }}
                className="mt-0.5"
                data-testid="graph-focus-include-pending"
              />
              <span>
                <span className="text-foreground block">
                  {t('graph.focusIncludePending', 'Include pending branches')}
                </span>
                {t(
                  'graph.focusIncludePendingHint',
                  'Branches that forked from it and are not merged back yet.',
                )}
              </span>
            </label>
          )}
        </PopoverContent>
      </Popover>
      {focus && (
        <button
          type="button"
          onClick={() => onFocusChange(null)}
          aria-label={t('graph.clearFocus', 'Stop focusing on this branch')}
          className="bg-accent text-accent-foreground border-accent-foreground/20 hover:text-foreground inline-flex items-center self-stretch rounded-r-md border border-l-0 px-1 transition-colors"
          data-testid="graph-focus-clear"
        >
          <X className="icon-xs" />
        </button>
      )}
    </div>
  );
}

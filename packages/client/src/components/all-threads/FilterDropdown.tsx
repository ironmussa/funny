import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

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
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

interface Props {
  label: string;
  /** `detail` is muted text after the option's label, on its line; `icon` sits before the label. */
  options: FilterOption[];
  selected: Set<string>;
  onToggle: (value: string) => void;
  counts?: Record<string, number>;
  testId?: string;
  /** Puts a field at the top of the menu that narrows the options by label and detail. */
  search?: { placeholder: string };
  /** Called when the menu opens: a caller that loads its counts lazily starts here. */
  onOpen?: () => void;
}

interface FilterOption {
  value: string;
  label: string;
  detail?: string;
  icon?: ReactNode;
}

function resolveTriggerLabel(
  label: string,
  options: FilterOption[],
  selected: Set<string>,
): string {
  if (selected.size === 0) return label;
  if (selected.size === 1) return options.find((o) => selected.has(o.value))?.label ?? label;
  return `${label} (${selected.size})`;
}

function FilterOptionLabel({ opt, count }: { opt: FilterOption; count: number | undefined }) {
  return (
    <>
      {opt.icon}
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className="shrink-0 whitespace-nowrap">{opt.label}</span>
        {opt.detail && (
          <span className="text-muted-foreground truncate font-mono text-xs">{opt.detail}</span>
        )}
      </span>
      {count != null && count > 0 && (
        <span className="text-muted-foreground tabular-nums">{count}</span>
      )}
    </>
  );
}

function matchesOption(_value: string, search: string, keywords?: string[]): number {
  return (keywords ?? []).join(' ').toLowerCase().includes(search.trim().toLowerCase()) ? 1 : 0;
}

/**
 * Multi-select chip and its menu, for the status / sync-state / lane filters.
 * A click toggles an option and keeps the menu open. With `search` the options
 * are a Command list with a search field, otherwise a plain menu.
 */
export function FilterDropdown({
  label,
  options,
  selected,
  onToggle,
  counts,
  testId,
  search,
  onOpen,
}: Props) {
  const { t } = useTranslation();
  const optionTestId = (value: string) => (testId ? `${testId}-option-${value}` : undefined);
  const handleOpenChange = (open: boolean) => {
    if (open) onOpen?.();
  };
  const trigger = (
    <button
      type="button"
      data-testid={testId}
      className={cn(
        'inline-flex items-center gap-1 px-2 py-1 text-xs rounded-md border transition-colors whitespace-nowrap',
        selected.size > 0
          ? 'bg-accent text-accent-foreground border-accent-foreground/20'
          : 'bg-transparent text-muted-foreground border-border hover:bg-accent/50 hover:text-foreground',
      )}
    >
      {resolveTriggerLabel(label, options, selected)}
      <ChevronDown className="icon-xs opacity-50" />
    </button>
  );

  if (search) {
    return (
      <Popover onOpenChange={handleOpenChange}>
        <PopoverTrigger asChild>{trigger}</PopoverTrigger>
        <PopoverContent align="start" padding="none" className="w-auto max-w-md min-w-60">
          <Command filter={matchesOption}>
            <CommandInput
              placeholder={search.placeholder}
              aria-label={search.placeholder}
              data-testid={testId ? `${testId}-search` : undefined}
            />
            <CommandList>
              <CommandEmpty>{t('commandPalette.noResults')}</CommandEmpty>
              <CommandGroup>
                {options.map((opt) => (
                  <CommandItem
                    key={opt.value}
                    value={opt.value}
                    keywords={[opt.label, opt.detail ?? '']}
                    checked={selected.has(opt.value)}
                    onSelect={() => onToggle(opt.value)}
                    data-testid={optionTestId(opt.value)}
                  >
                    <FilterOptionLabel opt={opt} count={counts?.[opt.value]} />
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    );
  }

  return (
    <DropdownMenu onOpenChange={handleOpenChange}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-40">
        {options.map((opt) => (
          <DropdownMenuCheckboxItem
            key={opt.value}
            checked={selected.has(opt.value)}
            onCheckedChange={() => onToggle(opt.value)}
            data-testid={optionTestId(opt.value)}
          >
            <FilterOptionLabel opt={opt} count={counts?.[opt.value]} />
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

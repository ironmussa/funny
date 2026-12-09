import { ArrowUpDown, Check, Layers, ListFilter } from 'lucide-react';
import { Fragment, useState, type KeyboardEvent, type ReactNode } from 'react';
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
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

import { WithTooltip } from './tooltip';

/** One value of a multi-value filter. */
export interface MultiSelectOption {
  /** The value sent to the API (label name or user login). */
  value: string;
  /** The display label. */
  label: string;
  /** Optional color dot (labels): a hex string without the leading `#`. */
  color?: string;
  /** Optional color dot given as a theme class (e.g. `bg-status-error`), for named colors. */
  dotClassName?: string;
  /** Optional avatar (users). */
  avatarUrl?: string;
}

/** One choice of a single-value filter (a state, a scope, a sort order). */
export interface FilterChoice {
  value: string;
  label: string;
  /** `data-testid` of the choice's row. */
  testId: string;
}

interface SectionBase {
  /** `data-testid` of the section's row; its panel's options derive theirs from it. */
  testId: string;
  icon: ReactNode;
  label: string;
  disabled?: boolean;
  /** Draw a line above the row, to group the sections. */
  separatorBefore?: boolean;
}

/** A filter with one value, listed as a plain menu: picking one replaces the other. */
export interface SingleFilterSection extends SectionBase {
  kind: 'single';
  value: string;
  /** The value that filters nothing: anything else counts as an active filter. */
  defaultValue: string;
  choices: FilterChoice[];
  onChange: (value: string) => void;
}

/** A filter with any number of values, listed with a search box: a click toggles one. */
export interface MultiFilterSection extends SectionBase {
  kind: 'multi';
  options: MultiSelectOption[];
  selected: string[];
  onChange: (next: string[]) => void;
  /** The row that clears the selection ("Anyone", "Any"). */
  anyLabel: string;
  searchPlaceholder: string;
  emptyText: string;
  /** Called when the section's panel opens and closes (to load its options on demand). */
  onOpenChange?: (open: boolean) => void;
  /** Shown under the options (a loading note). */
  footer?: ReactNode;
}

export type FilterSection = SingleFilterSection | MultiFilterSection;

/** True when the section filters something. */
function isSectionActive(section: FilterSection): boolean {
  return section.kind === 'single'
    ? section.value !== section.defaultValue
    : section.selected.length > 0;
}

/** What the row shows on its right: the picked value, "Anyone", or how many are picked. */
function sectionSummary(section: FilterSection): string {
  if (section.kind === 'single') {
    return section.choices.find((c) => c.value === section.value)?.label ?? section.value;
  }
  if (section.selected.length === 0) return section.anyLabel;
  if (section.selected.length === 1) {
    const [only] = section.selected;
    return section.options.find((o) => o.value === only)?.label ?? only;
  }
  return String(section.selected.length);
}

const TRIGGER_CLASS =
  'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs whitespace-nowrap transition-colors disabled:opacity-50';

function triggerClass(active: boolean) {
  return cn(
    TRIGGER_CLASS,
    active
      ? 'bg-accent text-accent-foreground border-accent-foreground/20'
      : 'border-border text-muted-foreground hover:bg-accent/50 hover:text-foreground bg-transparent',
  );
}

/** Section rows and choices: the menu's own items, at the toolbar's text size. */
const ROW_CLASS = 'text-xs';

/**
 * A toolbar "Filters" button whose menu lists every filter of a list with its
 * current value; hovering or clicking one opens its choices as a submenu.
 * Multi-value filters get a search box and an "Anyone" row that clears them,
 * and stay open while values are toggled.
 */
export function FilterMenu({
  sections,
  testId,
  label,
}: {
  sections: FilterSection[];
  /** `data-testid` of the "Filters" button. */
  testId: string;
  label?: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const activeCount = sections.filter(isSectionActive).length;

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button type="button" data-testid={testId} className={triggerClass(activeCount > 0)}>
          <ListFilter className="icon-xs opacity-70" />
          <span>{label ?? t('filters.filters', 'Filters')}</span>
          {activeCount > 0 && (
            <span
              className="bg-primary text-primary-foreground text-3xs ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 leading-none font-semibold tabular-nums"
              data-testid={`${testId}-count`}
            >
              {activeCount}
            </span>
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-52" data-testid={`${testId}-menu`}>
        {sections.map((section) => (
          <Fragment key={section.testId}>
            {section.separatorBefore && <DropdownMenuSeparator />}
            <DropdownMenuSub
              onOpenChange={
                section.kind === 'multi' ? (isOpen) => section.onOpenChange?.(isOpen) : undefined
              }
            >
              <DropdownMenuSubTrigger
                disabled={section.disabled}
                className={cn(
                  ROW_CLASS,
                  'data-disabled:pointer-events-none data-disabled:opacity-50',
                )}
                data-testid={section.testId}
              >
                <span className="text-muted-foreground flex shrink-0">{section.icon}</span>
                <span className="flex-1 truncate">{section.label}</span>
                <span
                  className={cn(
                    'max-w-24 truncate',
                    isSectionActive(section) ? 'text-foreground' : 'text-muted-foreground',
                  )}
                  data-testid={`${section.testId}-value`}
                >
                  {sectionSummary(section)}
                </span>
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent
                className={section.kind === 'multi' ? 'w-64 p-0' : 'w-48'}
                data-testid={`${section.testId}-panel`}
              >
                {section.kind === 'single' ? (
                  <ChoiceItems
                    choices={section.choices}
                    value={section.value}
                    onPick={section.onChange}
                  />
                ) : (
                  <MultiPanel section={section} />
                )}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The choices of a single-value filter or a sort: picking one closes the menu. */
function ChoiceItems({
  choices,
  value,
  onPick,
}: {
  choices: FilterChoice[];
  value: string;
  onPick: (value: string) => void;
}) {
  return (
    <DropdownMenuRadioGroup value={value} onValueChange={(next) => onPick(String(next))}>
      {choices.map((choice) => (
        <DropdownMenuRadioItem
          key={choice.value}
          value={choice.value}
          closeOnClick
          className={ROW_CLASS}
          data-testid={choice.testId}
        >
          {choice.label}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}

/**
 * Keys typed in the search box belong to the search and its list (cmdk), not to
 * the menu around it: its typeahead and arrow navigation would take the focus
 * away from the input. Escape and Tab still reach the menu, to close it.
 */
function keepKeysInSearch(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation();
}

function MultiPanel({ section }: { section: MultiFilterSection }) {
  const selected = new Set(section.selected);
  const toggle = (value: string) =>
    section.onChange(
      selected.has(value)
        ? section.selected.filter((v) => v !== value)
        : [...section.selected, value],
    );
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- only stops key events from bubbling to the menu
    <div onKeyDown={keepKeysInSearch}>
      <Command
        filter={(value, search) => (value.toLowerCase().includes(search.toLowerCase()) ? 1 : 0)}
      >
        <CommandInput
          placeholder={section.searchPlaceholder}
          textSize="xs"
          className="h-9"
          autoFocus
          data-testid={`${section.testId}-search`}
        />
        <CommandList>
          <CommandEmpty textSize="xs">{section.emptyText}</CommandEmpty>
          <CommandGroup>
            <CommandItem
              value={section.anyLabel}
              onSelect={() => section.onChange([])}
              textSize="xs"
              data-testid={`${section.testId}-any`}
            >
              <Layers className="icon-xs text-muted-foreground shrink-0" />
              <span className="flex-1 truncate">{section.anyLabel}</span>
              <Check
                className={cn(
                  'icon-xs shrink-0',
                  selected.size === 0 ? 'opacity-100' : 'opacity-0',
                )}
              />
            </CommandItem>
            {section.options.map((opt) => (
              <CommandItem
                key={opt.value}
                value={opt.label}
                onSelect={() => toggle(opt.value)}
                textSize="xs"
                data-testid={`${section.testId}-option-${opt.value}`}
              >
                {opt.color !== undefined && (
                  <span
                    className="size-2.5 shrink-0 rounded-full"
                    // ui-rules-allow: a GitHub label's own color, given as hex by the API.
                    style={{ backgroundColor: `#${opt.color}` }}
                  />
                )}
                {opt.dotClassName && (
                  <span className={cn('size-2.5 shrink-0 rounded-full', opt.dotClassName)} />
                )}
                {opt.avatarUrl && (
                  <img src={opt.avatarUrl} alt="" className="size-3.5 shrink-0 rounded-full" />
                )}
                <span className="flex-1 truncate">{opt.label}</span>
                <Check
                  className={cn(
                    'icon-xs shrink-0',
                    selected.has(opt.value) ? 'opacity-100' : 'opacity-0',
                  )}
                />
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </Command>
      {section.footer}
    </div>
  );
}

/** A toolbar "Sort" button whose menu lists the orders, the current one checked. */
export function SortMenu({
  value,
  choices,
  onChange,
  testId,
}: {
  value: string;
  choices: FilterChoice[];
  onChange: (value: string) => void;
  /** `data-testid` of the "Sort" button. */
  testId: string;
}) {
  const { t } = useTranslation();
  const current = choices.find((c) => c.value === value)?.label;
  return (
    <DropdownMenu>
      <WithTooltip label={current}>
        <DropdownMenuTrigger asChild>
          <button type="button" data-testid={testId} className={triggerClass(false)}>
            <ArrowUpDown className="icon-xs opacity-70" />
            <span>{t('filters.sort', 'Sort')}</span>
          </button>
        </DropdownMenuTrigger>
      </WithTooltip>
      <DropdownMenuContent align="start" className="w-52">
        <ChoiceItems choices={choices} value={value} onPick={onChange} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

import { ArrowUpDown, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/** The icon buttons at the right of a list's header (the thread list, the automation inbox). */

interface HeaderToolProps {
  icon: LucideIcon;
  label: string;
  testId: string;
}

/** An icon of a list's header that does one thing. */
export function HeaderTool({
  icon: Icon,
  label,
  testId,
  pressed,
  onClick,
}: HeaderToolProps & {
  /** For a tool that shows and hides something: whether it is shown. */
  pressed?: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="muted"
          size="icon-sm"
          data-testid={testId}
          aria-label={label}
          aria-pressed={pressed}
          onClick={onClick}
        >
          <Icon className="icon-base" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

/** An icon of a list's header that opens a menu. */
export function HeaderToolMenu({
  icon: Icon,
  label,
  testId,
  children,
}: HeaderToolProps & { children: ReactNode }) {
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button variant="muted-menu" size="icon-sm" data-testid={testId} aria-label={label}>
              <Icon className="icon-base" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end">{children}</DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The list's order, one of `options`. Each option's test id is `<testId>-<value>`. */
export function HeaderSortMenu<T extends string>({
  options,
  sort,
  onSort,
  testId,
}: {
  options: ReadonlyArray<{ value: T; label: string }>;
  sort: T;
  onSort: (sort: T) => void;
  testId: string;
}) {
  const { t } = useTranslation();
  return (
    <HeaderToolMenu icon={ArrowUpDown} label={t('sidebar.sortBy', 'Sort by')} testId={testId}>
      {options.map((option) => (
        <DropdownMenuCheckboxItem
          key={option.value}
          checked={sort === option.value}
          onCheckedChange={() => onSort(option.value)}
          data-testid={`${testId}-${option.value}`}
        >
          {option.label}
        </DropdownMenuCheckboxItem>
      ))}
    </HeaderToolMenu>
  );
}

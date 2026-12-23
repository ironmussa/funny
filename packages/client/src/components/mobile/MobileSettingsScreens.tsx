import { ArrowLeft, ChevronRight } from 'lucide-react';
import type { ComponentType } from 'react';
import { useTranslation } from 'react-i18next';

import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
import { ScrollArea } from '@/components/ui/scroll-area';

/**
 * The two screens the mobile settings share (a project's and funny's own): the
 * list of pages, and the header of the page opened from it.
 */

interface HeaderProps {
  /** What the page belongs to: a project's name, or "Settings". */
  root: string;
  /** The current page; absent when the root is the whole title. */
  current?: string;
  onBack: () => void;
  /** Makes the root a link back to the list. */
  onRoot?: () => void;
  /** `data-testid` prefix. */
  testId: string;
}

export function MobileSettingsHeader({ root, current, onBack, onRoot, testId }: HeaderProps) {
  const { t } = useTranslation();
  return (
    <header className="border-border flex h-14 shrink-0 items-center gap-2 border-b px-4">
      <button
        type="button"
        onClick={onBack}
        aria-label={t('common.back', 'Back')}
        className="hover:bg-accent -ml-1 rounded p-1"
        data-testid={`${testId}-back`}
      >
        <ArrowLeft className="icon-lg" />
      </button>
      <Breadcrumb className="min-w-0 flex-1">
        <BreadcrumbList className="flex-nowrap">
          <BreadcrumbItem className={current ? undefined : 'min-w-0'}>
            {!current && <BreadcrumbPage truncate>{root}</BreadcrumbPage>}
            {current && !onRoot && <span className="text-muted-foreground">{root}</span>}
            {current && onRoot && (
              <BreadcrumbLink asChild className="cursor-pointer">
                <button
                  type="button"
                  className="truncate"
                  onClick={onRoot}
                  data-testid={`${testId}-crumb-root`}
                >
                  {root}
                </button>
              </BreadcrumbLink>
            )}
          </BreadcrumbItem>
          {current && (
            <>
              <BreadcrumbSeparator />
              <BreadcrumbItem className="min-w-0">
                <BreadcrumbPage truncate>{current}</BreadcrumbPage>
              </BreadcrumbItem>
            </>
          )}
        </BreadcrumbList>
      </Breadcrumb>
    </header>
  );
}

interface ListItem<Id extends string> {
  id: Id;
  label: string;
  icon: ComponentType<{ className?: string }>;
}

interface ListProps<Id extends string> {
  items: readonly ListItem<Id>[];
  onOpen: (id: Id) => void;
  /** `data-testid` prefix of the rows. */
  testId: string;
}

export function MobileSettingsList<Id extends string>({ items, onOpen, testId }: ListProps<Id>) {
  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="flex flex-col p-2">
        {items.map(({ id, label, icon: ItemIcon }) => (
          <button
            key={id}
            type="button"
            onClick={() => onOpen(id)}
            data-testid={`${testId}-${id}`}
            className="hover:bg-accent active:bg-accent flex items-center gap-3 rounded-md px-3 py-3 text-left"
          >
            <ItemIcon className="icon-base text-muted-foreground shrink-0" />
            <span className="min-w-0 flex-1 truncate text-sm font-medium">{label}</span>
            <ChevronRight className="icon-sm text-muted-foreground shrink-0" />
          </button>
        ))}
      </div>
    </ScrollArea>
  );
}

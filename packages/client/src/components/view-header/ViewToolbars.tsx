import { Search } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { CORNER_CLEARANCE, cornerClearance } from '@/components/pane-corners/corner-clearance';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useUIStore } from '@/stores/ui-store';

/**
 * The header row shared by the thread list, the kanban board and the factory:
 * a "create" toolbar on the left (add project, new thread, …) and a "view"
 * toolbar on the right (search, the project filter, …), so every view opens
 * with the same controls in the same places.
 */
export function ViewToolbars({
  testIdPrefix,
  create,
  view,
}: {
  /** Prefix of the toolbars' test ids (`<prefix>-create-toolbar`, `<prefix>-view-toolbar`). */
  testIdPrefix: string;
  create: ReactNode;
  view: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex w-full items-center justify-between gap-2">
      <div
        role="toolbar"
        aria-label={t('sidebar.createToolbar', 'Create')}
        data-testid={`${testIdPrefix}-create-toolbar`}
        className="flex min-w-0 items-center gap-0.5"
      >
        {create}
      </div>
      <div
        role="toolbar"
        aria-label={t('sidebar.viewToolbar', 'View')}
        data-testid={`${testIdPrefix}-view-toolbar`}
        className="flex items-center gap-0.5"
      >
        {view}
      </div>
    </div>
  );
}

/** A board view's header bar: `ViewToolbars` with the thread list header's padding. */
export function ViewHeaderBar({
  testId,
  create,
  view,
  className,
}: {
  testId: string;
  create: ReactNode;
  view: ReactNode;
  className?: string;
}) {
  return (
    <div
      ref={cornerClearance}
      className={cn(
        'border-border flex h-10 shrink-0 items-center border-b px-2',
        CORNER_CLEARANCE,
        className,
      )}
      data-testid={testId}
    >
      <ViewToolbars testIdPrefix={testId} create={create} view={view} />
    </div>
  );
}

/** Opens the thread search popup (the same as Ctrl+Shift+L, `ThreadSearchDialog`). */
export function ThreadSearchButton({ testId }: { testId: string }) {
  const { t } = useTranslation();
  const label = t('sidebar.search', 'Search');
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="muted"
          size="icon-sm"
          data-testid={testId}
          aria-label={label}
          onClick={() => useUIStore.getState().setThreadSearchOpen(true)}
        >
          <Search className="icon-base" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

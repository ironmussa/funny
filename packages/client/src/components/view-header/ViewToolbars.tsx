import { Search } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { CORNER_CLEARANCE, cornerClearance } from '@/components/pane-corners/corner-clearance';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useUIStore } from '@/stores/ui-store';

/**
 * The header row shared by the thread list and the factory:
 * a "create" toolbar on the left (what only this view makes: a flow run) and
 * a "view" toolbar on the right (refresh, the list's menu, …), so every view
 * opens with its controls in the same places. The project filter, add project,
 * new thread and the thread search are in the app toolbar.
 */
export function ViewToolbars({
  testIdPrefix,
  create,
  view,
}: {
  /** Prefix of the toolbars' test ids (`<prefix>-create-toolbar`, `<prefix>-view-toolbar`). */
  testIdPrefix: string;
  /** Left out where the view makes nothing of its own (the thread list). */
  create?: ReactNode;
  view: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex w-full items-center justify-between gap-2">
      {create && (
        <div
          role="toolbar"
          aria-label={t('sidebar.createToolbar', 'Create')}
          data-testid={`${testIdPrefix}-create-toolbar`}
          className="flex min-w-0 items-center gap-0.5"
        >
          {create}
        </div>
      )}
      <div
        role="toolbar"
        aria-label={t('sidebar.viewToolbar', 'View')}
        data-testid={`${testIdPrefix}-view-toolbar`}
        className="ml-auto flex items-center gap-0.5"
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
  create?: ReactNode;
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

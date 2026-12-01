import { ExternalLink, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { SearchBar, type SearchBarProps } from '@/components/ui/search-bar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/**
 * The bar at the top of a review-pane tab (History, PRs, Actions, Issues):
 * the tab's filters first, then a spacer and the count at the
 * right edge. Refresh and "open on GitHub" sit on the search line, left of the
 * search. It stays on one line: when the pane is too narrow for it, it scrolls
 * sideways.
 */
export function TabToolbar({
  children,
  'data-testid': testId,
}: {
  children: ReactNode;
  'data-testid'?: string;
}) {
  return (
    <div
      className="border-sidebar-border bg-background flex min-h-9 items-center gap-1 overflow-x-auto border-b px-2 py-1 text-xs"
      data-testid={testId}
    >
      {children}
    </div>
  );
}

/** Pushes the following toolbar items to the right edge. */
export function TabToolbarSpacer() {
  return <div className="min-w-0 flex-1" />;
}

export function TabToolbarRefresh({
  loading,
  onRefresh,
  'data-testid': testId,
}: {
  loading: boolean;
  onRefresh: () => void;
  'data-testid': string;
}) {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="muted"
          size="icon-sm"
          onClick={onRefresh}
          disabled={loading}
          aria-label={t('common.refresh', 'Refresh')}
          className="shrink-0"
          data-testid={testId}
        >
          <RefreshCw className={cn('icon-base', loading && 'animate-spin')} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{t('common.refresh', 'Refresh')}</TooltipContent>
    </Tooltip>
  );
}

export function TabToolbarExternalLink({
  href,
  label,
  'data-testid': testId,
}: {
  href: string;
  label: string;
  'data-testid': string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="muted"
          size="icon-sm"
          className="shrink-0"
          data-testid={testId}
          render={<a href={href} target="_blank" rel="noopener noreferrer" aria-label={label} />}
        >
          <ExternalLink className="icon-base" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The search line under a review-pane tab's toolbar (Changes, History, Stash,
 * Worktrees, PRs, Actions, Issues): the tab's refresh and "open on GitHub" buttons
 * (`leading`) on the left, then the search bar with its result count and a
 * clear button. It never takes the focus on its own.
 */
export function TabSearchRow({
  leading,
  ...props
}: SearchBarProps & {
  /** Shown left of the search bar: refresh, then "open on GitHub". */
  leading?: ReactNode;
}) {
  return (
    <div className="border-sidebar-border bg-background flex shrink-0 items-center gap-1 border-b px-2 py-1">
      {leading}
      <div className="min-w-0 flex-1">
        <SearchBar autoFocus={false} {...props} />
      </div>
    </div>
  );
}

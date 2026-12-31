import { ExternalLink, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { SearchBar, type SearchBarProps } from '@/components/ui/search-bar';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/**
 * The bar of a review-pane tab's controls (Changes, Stash, Actions, History):
 * refresh first, then the tab's filters, a spacer and the count at the right
 * edge. It is above the search line, except in History, where it holds the
 * filters alone, under the search line. It stays on one line: when the pane is
 * too narrow for it, it scrolls sideways.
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
      className="border-sidebar-border bg-background flex min-h-10 items-center gap-1 overflow-x-auto border-b px-2 py-1 text-xs"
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
          size="icon-xs"
          onClick={onRefresh}
          disabled={loading}
          aria-label={t('common.refresh', 'Refresh')}
          className="shrink-0"
          data-testid={testId}
        >
          <Spinner icon={RefreshCw} size="base" spinning={loading} />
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
          size="icon-xs"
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
 * A tab's item count, shown beside its search box: `countLabel(shown)` ("51
 * files") while every item shows, `shown/total` while a search or filter hides some.
 */
export function tabCountLabel(
  shown: number,
  total: number,
  countLabel: (count: number) => string,
): string {
  return shown === total ? countLabel(shown) : `${shown}/${total}`;
}

/**
 * The search line of a review-pane tab (Changes, History, Stash, Worktrees,
 * PRs, Actions, Issues): the search bar with its result count and a clear
 * button. Refresh comes first (`leading`) where this is the tab's first line
 * (History, Issues, PRs), as it does in `TabToolbar`, and "open on GitHub" is at
 * the right edge (`trailing`) on GitHub tabs. It never takes the focus on its own.
 */
export function TabSearchRow({
  leading,
  trailing,
  ...props
}: SearchBarProps & {
  /** Shown at the left edge, before the search bar: refresh. */
  leading?: ReactNode;
  /** Shown at the right edge, after the search bar: "open on GitHub". */
  trailing?: ReactNode;
}) {
  return (
    <div className="border-sidebar-border bg-background flex shrink-0 items-center gap-1 border-b px-2 py-1">
      {leading}
      <div className="min-w-0 flex-1">
        <SearchBar autoFocus={false} {...props} />
      </div>
      {trailing}
    </div>
  );
}

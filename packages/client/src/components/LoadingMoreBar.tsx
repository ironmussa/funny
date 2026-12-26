import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/utils';

/**
 * The next page of an infinite list is loading: a thin endless bar on the edge
 * of the scroll area where the new rows will appear. A direct child of the
 * scrolled content, after the last row (`bottom`) or before the first (`top`).
 * Under rows that do not fill a flex-column scroll area, it stays at the area's
 * bottom, not against the last row.
 *
 * It takes no height, and its empty wrapper stays when nothing loads (a list
 * spaced with `space-y` would move otherwise), so rows never shift. The first
 * load of a list, with no rows yet, shows a spinner (`LoadingState`) instead.
 */
export function LoadingMoreBar({
  loading,
  edge = 'bottom',
  padded = false,
  testId,
}: {
  loading: boolean;
  edge?: 'top' | 'bottom';
  /** The scroll area has `p-2`: reach over it to the edge. */
  padded?: boolean;
  testId?: string;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={cn(
        'pointer-events-none sticky z-20 h-0 w-full shrink-0',
        edge === 'top' ? 'top-0' : 'bottom-0 mt-auto',
      )}
    >
      {loading && (
        <div
          role="progressbar"
          aria-label={t('common.loadingMore', 'Loading more…')}
          data-testid={testId}
          className={cn(
            'bg-primary/15 absolute h-0.5 overflow-hidden',
            padded ? '-inset-x-2' : 'inset-x-0',
            edge === 'top' ? (padded ? '-top-2' : 'top-0') : padded ? '-bottom-2' : 'bottom-0',
          )}
        >
          <div className="animate-loading-bar bg-primary h-full w-2/5 motion-reduce:w-full motion-reduce:animate-pulse" />
        </div>
      )}
    </div>
  );
}

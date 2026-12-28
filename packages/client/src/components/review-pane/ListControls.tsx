import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { TriCheckbox } from '@/components/ui/tri-checkbox';
import { selectAllState } from '@/lib/capped-selection';

/**
 * The line above the issues or the pull requests: the checkbox that selects
 * every listed one, with how many are, then the filters, or the selection's
 * actions in their place (`children`). With nothing to select it keeps the
 * filters alone, so a filter that matches nothing can still be changed.
 */
export function ListControls({
  selected,
  selectable,
  max,
  onToggleAll,
  selectAllLabel,
  testIdPrefix,
  children,
}: {
  /** How many are selected, out of `selectable`; one action takes at most `max`. */
  selected: number;
  selectable: number;
  max: number;
  onToggleAll: () => void;
  selectAllLabel: string;
  testIdPrefix: 'issues' | 'prs';
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div
      // Same padding, gap and icon slot as the rows, so the checkboxes line up.
      className="border-sidebar-border flex min-h-10 shrink-0 items-center gap-2 border-b px-3 py-1"
      data-testid={`${testIdPrefix}-controls`}
    >
      {selectable > 0 && (
        <>
          <span className="icon-sm grid shrink-0 place-items-center">
            <TriCheckbox
              state={selectAllState(selected, selectable, max)}
              onToggle={onToggleAll}
              aria-label={selectAllLabel}
              data-testid={`${testIdPrefix}-select-all`}
            />
          </span>
          <span
            className="text-muted-foreground shrink-0 text-xs"
            data-testid={`${testIdPrefix}-selection-count`}
          >
            {selected}/{selectable} {t('review.selected', 'selected')}
          </span>
        </>
      )}
      {children}
    </div>
  );
}

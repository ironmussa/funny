import type { RunTriageStatus } from '@funny/shared';
import { Check, ListX, type LucideIcon, RotateCcw, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { TooltipIconButton } from '@/components/ui/tooltip-icon-button';
import { TriCheckbox } from '@/components/ui/tri-checkbox';
import { triageRuns } from '@/data/automations/actions';

import type { InboxSelection } from './use-inbox-selection';

/** The checkbox that takes every listed run, and how many are selected. Nothing with no run. */
export function InboxSelectAll({ selection }: { selection: InboxSelection }) {
  const { t } = useTranslation();
  const count = selection.selected.length;
  if (selection.visibleCount === 0) return null;
  const state =
    count === 0 ? 'unchecked' : count === selection.visibleCount ? 'checked' : 'indeterminate';

  return (
    <div className="flex min-w-0 items-center gap-2 text-xs">
      <TriCheckbox
        state={state}
        onToggle={selection.toggleAll}
        aria-label={t('automationInbox.selectAll')}
        data-testid="inbox-select-all"
      />
      {count > 0 && (
        <span className="truncate font-medium" data-testid="inbox-selected-count">
          {t('automationInbox.selectedCount', { count })}
        </span>
      )}
    </div>
  );
}

const BULK_ACTIONS: ReadonlyArray<{
  status: RunTriageStatus;
  icon: LucideIcon;
  labelKey: string;
  testId: string;
}> = [
  {
    status: 'reviewed',
    icon: Check,
    labelKey: 'automationInbox.markReviewed',
    testId: 'inbox-bulk-review',
  },
  {
    status: 'dismissed',
    icon: X,
    labelKey: 'automationInbox.dismiss',
    testId: 'inbox-bulk-dismiss',
  },
  {
    status: 'pending',
    icon: RotateCcw,
    labelKey: 'automationInbox.moveToPending',
    testId: 'inbox-bulk-pending',
  },
];

/** The status changes to apply to every selected run at once, as icons: the inbox can be narrow. */
export function InboxBulkActions({ selection }: { selection: InboxSelection }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);

  const apply = (status: RunTriageStatus) => {
    setBusy(true);
    void triageRuns(selection.selected, status).then(() => {
      setBusy(false);
      selection.clear();
    });
  };

  return (
    <div className="flex shrink-0 items-center gap-0.5">
      {BULK_ACTIONS.map(({ status, icon: Icon, labelKey, testId }) => (
        <TooltipIconButton
          key={status}
          variant="muted"
          size="icon-sm"
          tooltip={t(labelKey)}
          aria-label={t(labelKey)}
          disabled={busy}
          data-testid={testId}
          onClick={() => apply(status)}
        >
          <Icon className="icon-base" />
        </TooltipIconButton>
      ))}
      <TooltipIconButton
        variant="muted"
        size="icon-sm"
        tooltip={t('automationInbox.clearSelection')}
        aria-label={t('automationInbox.clearSelection')}
        data-testid="inbox-clear-selection"
        onClick={selection.clear}
      >
        <ListX className="icon-base" />
      </TooltipIconButton>
    </div>
  );
}

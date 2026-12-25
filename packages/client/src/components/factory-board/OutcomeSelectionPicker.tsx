/**
 * Picks what the outcome breakdown covers (openspec factory-outcomes-over-time):
 * a rolling window of 7, 30 or 90 days, or one week or month, chosen from the
 * last ones with a period picker.
 */
import {
  lastPeriods,
  periodStartOf,
  type FactoryOutcomePeriod,
} from '@funny/shared/contracts/factory-outcome-periods';
import {
  FACTORY_OUTCOMES_WINDOWS,
  type FactoryOutcomesSelection,
} from '@funny/shared/contracts/factory-outcomes';
import { useTranslation } from 'react-i18next';

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useMinuteTick } from '@/hooks/use-minute-tick';

/** How many past periods the picker offers. */
const PICKABLE_PERIODS = 12;

/** A period's label: `Week of Dec 7, 2026` or `December 2026` (UTC). */
export function periodLabel(period: FactoryOutcomePeriod, start: string | number): string {
  const date = new Date(start);
  if (period === 'month') {
    return date.toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  }
  const day = date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return `Week of ${day}`;
}

function toggleValueOf(selection: FactoryOutcomesSelection): string {
  return 'period' in selection ? selection.period : String(selection.windowDays);
}

/** The selection a toggle value names; a period starts at the current one. */
function selectionOfToggle(value: string, now: number): FactoryOutcomesSelection | null {
  if (value === 'week' || value === 'month') {
    return { period: value, start: new Date(periodStartOf(value, now)).toISOString() };
  }
  const days = FACTORY_OUTCOMES_WINDOWS.find((option) => String(option) === value);
  return days ? { windowDays: days } : null;
}

export function OutcomeSelectionPicker({
  selection,
  onSelectionChange,
  now: nowOverride,
}: {
  selection: FactoryOutcomesSelection;
  onSelectionChange: (selection: FactoryOutcomesSelection) => void;
  now?: number;
}) {
  const { t } = useTranslation();
  const tick = useMinuteTick();
  const now = nowOverride ?? tick;
  const periods =
    'period' in selection ? lastPeriods(selection.period, PICKABLE_PERIODS, now).reverse() : [];
  return (
    <div className="flex flex-wrap items-center gap-2">
      {'period' in selection && (
        <Select
          value={new Date(
            periodStartOf(selection.period, Date.parse(selection.start)),
          ).toISOString()}
          onValueChange={(start) => onSelectionChange({ period: selection.period, start })}
        >
          <SelectTrigger size="xs" className="w-48" data-testid="factory-outcomes-period-select">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {periods.map((range) => {
              const start = new Date(range.from).toISOString();
              return (
                <SelectItem
                  key={start}
                  value={start}
                  data-testid={`factory-outcomes-period-${start.slice(0, 10)}`}
                >
                  {periodLabel(selection.period, range.from)}
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
      )}
      <ToggleGroup
        size="xs"
        variant="outline"
        value={[toggleValueOf(selection)]}
        onValueChange={([value]) => {
          const next = value ? selectionOfToggle(value, now) : null;
          if (next) onSelectionChange(next);
        }}
        aria-label={t('factoryView.outcomes.windowLabel', 'Outcome window')}
        data-testid="factory-outcomes-window"
      >
        {FACTORY_OUTCOMES_WINDOWS.map((days) => (
          <ToggleGroupItem
            key={days}
            value={String(days)}
            data-testid={`factory-outcomes-window-${days}`}
          >
            {t('factoryView.outcomes.daysShort', '{{days}}d', { days })}
          </ToggleGroupItem>
        ))}
        <ToggleGroupItem value="week" data-testid="factory-outcomes-window-week">
          {t('factoryView.outcomes.week', 'Week')}
        </ToggleGroupItem>
        <ToggleGroupItem value="month" data-testid="factory-outcomes-window-month">
          {t('factoryView.outcomes.month', 'Month')}
        </ToggleGroupItem>
      </ToggleGroup>
    </div>
  );
}

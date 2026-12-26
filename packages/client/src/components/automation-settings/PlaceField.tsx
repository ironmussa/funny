import type { AutomationPlace } from '@funny/shared/contracts/automations';
import { useTranslation } from 'react-i18next';

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

import { canRunIn } from './automation-form';

const PLACES: readonly AutomationPlace[] = ['worktree', 'sandbox'];

/** Where the runs of an automation work, and what choosing it means. */
export function PlaceField({
  runsIn,
  provider,
  hasCheck,
  onChange,
}: {
  runsIn: AutomationPlace;
  provider: string;
  hasCheck: boolean;
  onChange: (runsIn: AutomationPlace) => void;
}) {
  const { t } = useTranslation();
  const possible = canRunIn(runsIn, provider);
  return (
    <div>
      <label htmlFor="automation-runs-in" className="settings-label">
        {t('automationPlace.title')}
      </label>
      <Select
        value={runsIn}
        onValueChange={(value) => {
          const place = PLACES.find((one) => one === value);
          if (place) onChange(place);
        }}
      >
        <SelectTrigger
          id="automation-runs-in"
          className="w-full"
          data-testid="automation-form-runs-in"
        >
          <SelectValue>{t(`automationPlace.${runsIn}`)}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {PLACES.map((place) => (
            <SelectItem
              key={place}
              value={place}
              disabled={!canRunIn(place, provider)}
              data-testid={`automation-form-runs-in-${place}`}
            >
              {t(`automationPlace.${place}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-muted-foreground mt-1 text-xs" data-testid="automation-runs-in-hint">
        {t(`automationPlace.${runsIn}Hint`)}
        {runsIn === 'sandbox' && hasCheck && <> {t('automationPlace.trialHint')}</>}
      </p>
      {!possible && (
        <p className="text-status-error mt-1 text-xs" data-testid="automation-runs-in-problem">
          {t('automationPlace.unsupported')}
        </p>
      )}
    </div>
  );
}

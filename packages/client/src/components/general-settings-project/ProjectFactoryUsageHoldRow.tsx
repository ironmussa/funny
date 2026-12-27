/**
 * From which 5-hour usage of the member's own account their factory starts
 * nothing new (issue #799).
 */
import { USAGE_HOLD_PERCENT_RANGE } from '@funny/shared/contracts/factory';
import { useTranslation } from 'react-i18next';

import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import type { SaveFactorySettingsInput } from '@/lib/api/factory';

import { ProjectSettingRow } from './setting-primitives';

const { min, max } = USAGE_HOLD_PERCENT_RANGE;

export function ProjectFactoryUsageHoldRow({
  usageHoldPercent,
  rowKey,
  onSave,
}: {
  usageHoldPercent: number;
  /** Changes after every save, so the input re-reads the confirmed value. */
  rowKey: string;
  onSave: (input: Pick<SaveFactorySettingsInput, 'usageHoldPercent'>) => void;
}) {
  const { t } = useTranslation();
  const savePercent = (value: string) => {
    const next = Number(value);
    if (next === usageHoldPercent) return;
    if (!Number.isInteger(next) || next < min || next > max) {
      toast.error(
        t(
          'settings.projectFactoryUsageHoldInvalid',
          'Use a whole percentage from {{min}} to {{max}}',
          { min, max },
        ),
      );
      return;
    }
    onSave({ usageHoldPercent: next });
  };
  return (
    <ProjectSettingRow
      settingId="factory.usageHold"
      title={t('settings.projectFactoryUsageHold', 'Hold new runs at 5-hour usage (%)')}
      description={t(
        'settings.projectFactoryUsageHoldDesc',
        "Nothing new starts while your account's 5-hour usage is at this percentage or above. Runs in progress go on, and the queue starts again by itself",
      )}
    >
      <Input
        key={`usage-${rowKey}`}
        type="number"
        min={min}
        max={max}
        defaultValue={usageHoldPercent}
        className="w-[220px]"
        data-testid="settings-factory-usage-hold"
        onBlur={(e) => savePercent(e.target.value)}
      />
    </ProjectSettingRow>
  );
}

import { DEVICE_MAX_EMULATORS_LIMITS } from '@funny/shared/contracts/profile';
import { useTranslation } from 'react-i18next';

import { SettingRow } from '@/components/settings/SettingRow';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { toast } from '@/components/ui/toast';
import { updateProfile } from '@/data/profile/actions';
import { useProfile } from '@/data/profile/hooks';

const { min, max } = DEVICE_MAX_EMULATORS_LIMITS;
const CHOICES = Array.from({ length: max - min + 1 }, (_, i) => min + i);

/**
 * Preferences › General: how many Android emulators run at once on the user's
 * runner (`deviceMaxEmulators`, openspec `device-emulator-queue`). The runner
 * reads it each time it gives a place, so it applies without a restart.
 */
export function DeviceEmulatorsSetting() {
  const { t } = useTranslation();
  const profile = useProfile();
  if (!profile) return null;

  const save = async (value: string) => {
    const result = await updateProfile({ deviceMaxEmulators: Number(value) });
    if (result.isOk()) toast.success(t('settings.saved'), { id: 'settings-saved' });
    else toast.error(t('profile.saveFailed'));
  };

  return (
    <SettingRow
      settingId="general.device-emulators"
      title={t('settings.deviceEmulators')}
      description={t('settings.deviceEmulatorsDesc')}
    >
      <Select value={String(profile.deviceMaxEmulators ?? min)} onValueChange={(v) => void save(v)}>
        <SelectTrigger className="w-[80px]" data-testid="settings-device-emulators">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {CHOICES.map((count) => (
            <SelectItem
              key={count}
              value={String(count)}
              data-testid={`settings-device-emulators-${count}`}
            >
              {count}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SettingRow>
  );
}

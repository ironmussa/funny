import {
  DEFAULT_THREAD_MESSAGE_LIMITS,
  type ThreadMessageLimits,
} from '@funny/shared/contracts/thread-messages';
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

type Limit = keyof ThreadMessageLimits;

const CHOICES: Record<Limit, readonly number[]> = {
  chainDepth: [1, 2, 3, 5, 10, 15, 20, 30, 50],
  perHour: [5, 10, 20, 30, 50, 100, 200],
  held: [1, 3, 5, 10, 20, 50],
  length: [5_000, 10_000, 20_000, 50_000, 100_000],
};

/** The choices, with the saved value among them when it is another one. */
function withSaved(choices: readonly number[], saved: number): number[] {
  return [...new Set([...choices, saved])].sort((a, b) => a - b);
}

function LimitSelect({ limit, testId }: { limit: Limit; testId: string }) {
  const { t, i18n } = useTranslation();
  const value = (useProfile()?.threadMessageLimits ?? DEFAULT_THREAD_MESSAGE_LIMITS)[limit];

  const save = async (next: string) => {
    const result = await updateProfile({ threadMessageLimits: { [limit]: Number(next) } });
    if (result.isOk()) toast.success(t('settings.saved'), { id: 'settings-saved' });
    else toast.error(t('profile.saveFailed'));
  };

  return (
    <Select value={String(value)} onValueChange={(next) => void save(next)}>
      <SelectTrigger className="w-[110px]" data-testid={testId}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {withSaved(CHOICES[limit], value).map((choice) => (
          <SelectItem key={choice} value={String(choice)} data-testid={`${testId}-${choice}`}>
            {choice.toLocaleString(i18n.language)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * Preferences › General: the limits on the messages the user's threads send
 * each other (`threadMessageLimits`, openspec `thread-to-thread-messages`). The
 * server reads them at each message, so a change applies at once.
 */
export function ThreadMessageLimitsSetting() {
  const { t } = useTranslation();
  if (!useProfile()) return null;

  return (
    <>
      <SettingRow
        settingId="general.thread-message-chain"
        title={t('settings.threadMessageChain')}
        description={t('settings.threadMessageChainDesc')}
      >
        <LimitSelect limit="chainDepth" testId="settings-thread-message-chain" />
      </SettingRow>
      <SettingRow
        settingId="general.thread-message-per-hour"
        title={t('settings.threadMessagePerHour')}
        description={t('settings.threadMessagePerHourDesc')}
      >
        <LimitSelect limit="perHour" testId="settings-thread-message-per-hour" />
      </SettingRow>
      <SettingRow
        settingId="general.thread-message-held"
        title={t('settings.threadMessageHeld')}
        description={t('settings.threadMessageHeldDesc')}
      >
        <LimitSelect limit="held" testId="settings-thread-message-held" />
      </SettingRow>
      <SettingRow
        settingId="general.thread-message-length"
        title={t('settings.threadMessageLength')}
        description={t('settings.threadMessageLengthDesc')}
      >
        <LimitSelect limit="length" testId="settings-thread-message-length" />
      </SettingRow>
    </>
  );
}

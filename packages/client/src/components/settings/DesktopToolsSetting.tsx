import type { DesktopAvailability, UpdateProfileRequest } from '@funny/shared';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import { SettingRow } from '@/components/settings/SettingRow';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { updateProfile } from '@/data/profile/actions';
import { useProfile } from '@/data/profile/hooks';
import { useDesktopAvailability } from '@/data/runner/hooks';

/** One line saying whether the user's runner can offer the desktop tools, and why not. */
function availabilityText(
  t: TFunction,
  read: { availability: DesktopAvailability | undefined; loading: boolean; failed: boolean },
): string {
  const { availability } = read;
  if (!availability)
    return read.failed ? t('settings.desktopToolsUnknown') : t('settings.desktopToolsChecking');
  if (availability.available) {
    const detail = [
      availability.session,
      availability.version && `agent-desktop ${availability.version}`,
    ]
      .filter(Boolean)
      .join(', ');
    return t('settings.desktopToolsAvailable', { detail: detail || availability.platform });
  }
  switch (availability.reason) {
    case 'not-installed':
      return t('settings.desktopToolsNotInstalled');
    case 'no-graphical-session':
      return t('settings.desktopToolsNoSession');
    default:
      return t('settings.desktopToolsNoAccessibility');
  }
}

/**
 * Preferences › General: "Let agents use my desktop" (`funny_desktop`). Saved
 * in the user's profile and read by their runner at each agent start, so it
 * applies to the next thread without a restart. Off by default. Beside it,
 * whether the runner can offer the tools at all, and "Show my screen in the
 * desktop panel" (`desktopFramesEnabled`, on by default): the screen capture
 * after each action, which only the panel shows, and "Show the agent's cursor
 * on my screen" (`desktopCursorEnabled`, on by default): agent-desktop's
 * cursor overlay on the user's own screen, presentation only, and "Let agents
 * use my mouse and keyboard" (`desktopHeadedEnabled`, off by default): an agent
 * may retry an action the headless way could not do with the user's real input.
 */
export function DesktopToolsSetting() {
  const { t } = useTranslation();
  const profile = useProfile();
  const availability = useDesktopAvailability();
  if (!profile) return null;

  const save = async (
    update: Pick<
      UpdateProfileRequest,
      | 'desktopToolsEnabled'
      | 'desktopFramesEnabled'
      | 'desktopCursorEnabled'
      | 'desktopHeadedEnabled'
    >,
  ) => {
    const result = await updateProfile(update);
    if (result.isOk()) toast.success(t('settings.saved'), { id: 'settings-saved' });
    else toast.error(t('profile.saveFailed'));
  };

  return (
    <>
      <SettingRow
        settingId="general.desktop-tools"
        title={t('settings.desktopTools')}
        description={`${t('settings.desktopToolsDesc')} ${availabilityText(t, availability)}`}
      >
        <Switch
          checked={profile.desktopToolsEnabled}
          onCheckedChange={(checked) => void save({ desktopToolsEnabled: checked })}
          data-testid="settings-desktop-tools-toggle"
        />
      </SettingRow>
      <SettingRow
        // Indexed with the row above (`general.desktop-tools`), which it depends on.
        settingId={null}
        title={t('settings.desktopFrames')}
        description={t('settings.desktopFramesDesc')}
      >
        <Switch
          checked={profile.desktopFramesEnabled}
          disabled={!profile.desktopToolsEnabled}
          onCheckedChange={(checked) => void save({ desktopFramesEnabled: checked })}
          data-testid="settings-desktop-frames-toggle"
        />
      </SettingRow>
      <SettingRow
        // Indexed with the row above (`general.desktop-tools`), which it depends on.
        settingId={null}
        title={t('settings.desktopCursor')}
        description={t('settings.desktopCursorDesc')}
      >
        <Switch
          checked={profile.desktopCursorEnabled}
          disabled={!profile.desktopToolsEnabled}
          onCheckedChange={(checked) => void save({ desktopCursorEnabled: checked })}
          data-testid="settings-desktop-cursor-toggle"
        />
      </SettingRow>
      <SettingRow
        // Indexed with the row above (`general.desktop-tools`), which it depends on.
        settingId={null}
        title={t('settings.desktopHeaded')}
        description={t('settings.desktopHeadedDesc')}
      >
        <Switch
          checked={profile.desktopHeadedEnabled}
          disabled={!profile.desktopToolsEnabled}
          onCheckedChange={(checked) => void save({ desktopHeadedEnabled: checked })}
          data-testid="settings-desktop-headed-toggle"
        />
      </SettingRow>
    </>
  );
}

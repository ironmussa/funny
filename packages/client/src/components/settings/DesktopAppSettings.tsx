import type {
  DesktopCapability,
  DesktopSettingsSnapshot,
  DesktopSettingsUpdate,
} from '@funny/client-core';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { SettingRow } from '@/components/settings/SettingRow';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { clientComposition } from '@/platform/client-composition';

type ServerMode = DesktopSettingsSnapshot['serverMode'];

/**
 * Preferences › General, in the desktop app only: which server the app uses
 * (the bundled one, or a remote funny server) and whether it starts a local
 * runner beside the bundled server. Saved in the app's own settings file
 * through the preload's `settings.update`, which validates the remote URL
 * (https, or http on loopback); the app reads them when it starts, so a change
 * applies after a restart.
 */
export function DesktopAppSettings({
  desktop = clientComposition.platform.desktop,
}: {
  desktop?: DesktopCapability;
}) {
  if (!desktop) return null;
  return <DesktopAppSettingsRows desktop={desktop} />;
}

function DesktopAppSettingsRows({ desktop }: { desktop: DesktopCapability }) {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<DesktopSettingsSnapshot | null>(null);
  const [mode, setMode] = useState<ServerMode>('local');
  const [url, setUrl] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void desktop.settings.get().then(
      (loaded) => {
        if (cancelled) return;
        setSettings(loaded);
        setMode(loaded.serverMode);
        setUrl(loaded.remoteServerUrl ?? '');
      },
      () => {
        if (!cancelled) toast.error(t('settings.desktopAppLoadFailed'));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [desktop, t]);

  if (!settings) return null;

  const save = async (patch: DesktopSettingsUpdate): Promise<boolean> => {
    const result = await desktop.settings.update(patch).catch(() => null);
    if (!result) {
      toast.error(t('profile.saveFailed'));
      return false;
    }
    if (!result.ok) {
      setUrlError(result.error);
      return false;
    }
    setUrlError(null);
    setSettings(result.settings);
    setMode(result.settings.serverMode);
    setUrl(result.settings.remoteServerUrl ?? '');
    toast.success(t('settings.desktopAppSavedRestart'), { id: 'settings-saved' });
    return true;
  };

  const chooseMode = (next: ServerMode) => {
    setMode(next);
    setUrlError(null);
    // The bundled server needs no URL: save at once. A remote one waits for its URL.
    if (next === 'local') void save({ serverMode: 'local' });
  };

  const remoteDirty =
    mode === 'remote' &&
    (settings.serverMode !== 'remote' || (settings.remoteServerUrl ?? '') !== url.trim());

  return (
    <>
      <SettingRow
        settingId="general.desktop-server"
        title={t('settings.desktopServer')}
        description={t('settings.desktopServerDesc')}
      >
        <Select
          value={mode}
          onValueChange={(value) => chooseMode(value === 'remote' ? 'remote' : 'local')}
        >
          <SelectTrigger className="w-[160px]" data-testid="settings-desktop-server-mode">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="local" data-testid="settings-desktop-server-mode-local">
              {t('settings.desktopServerLocal')}
            </SelectItem>
            <SelectItem value="remote" data-testid="settings-desktop-server-mode-remote">
              {t('settings.desktopServerRemote')}
            </SelectItem>
          </SelectContent>
        </Select>
      </SettingRow>
      {mode === 'remote' && (
        <SettingRow
          // Indexed with the server row above (`general.desktop-server`).
          settingId={null}
          title={t('settings.desktopServerUrl')}
          description={urlError ?? t('settings.desktopServerUrlDesc')}
        >
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void save({ serverMode: 'remote', remoteServerUrl: url });
            }}
          >
            <Input
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://funny.example.com"
              aria-invalid={urlError !== null}
              className="w-[260px]"
              data-testid="settings-desktop-server-url"
            />
            <Button
              type="submit"
              size="sm"
              disabled={!remoteDirty || url.trim() === ''}
              data-testid="settings-desktop-server-save"
            >
              {t('common.save')}
            </Button>
          </form>
        </SettingRow>
      )}
      <SettingRow
        settingId="general.desktop-local-runner"
        title={t('settings.desktopLocalRunner')}
        description={t('settings.desktopLocalRunnerDesc')}
      >
        <Switch
          checked={settings.startLocalRunner}
          // Only the bundled server starts a runner; a remote server uses the user's own.
          disabled={settings.serverMode === 'remote'}
          onCheckedChange={(checked) => void save({ startLocalRunner: checked })}
          data-testid="settings-desktop-local-runner"
        />
      </SettingRow>
    </>
  );
}

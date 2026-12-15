import { FolderOpen, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { SettingAnchor } from '@/components/settings/SettingRow';
import { toast } from '@/components/ui/toast';
import { TooltipIconButton } from '@/components/ui/tooltip-icon-button';
import { api } from '@/lib/api';
import type { AllowedBrowseRoot } from '@/lib/api/browse';

/**
 * Preferences › General: the folders outside the home folder that the folder
 * picker may open on the user's runner (allowed from the picker, kept on the
 * runner's machine). Each saved one can be removed; one set in the runner's
 * `FUNNY_BROWSE_ROOTS` is only shown.
 */
export function AllowedBrowseRootsSetting() {
  const { t } = useTranslation();
  const [roots, setRoots] = useState<AllowedBrowseRoot[] | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void api.allowedBrowseRoots().then((result) => {
      if (cancelled) return;
      setRoots(result.isOk() ? result.value.roots : []);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const remove = async (path: string) => {
    setRemoving(path);
    const result = await api.removeAllowedBrowseRoot(path);
    setRemoving(null);
    if (result.isErr()) {
      toast.error(result.error.message);
      return;
    }
    setRoots(result.value.roots);
  };

  return (
    <SettingAnchor
      settingId="general.allowed-browse-roots"
      className="settings-row flex-col items-stretch"
    >
      <div className="min-w-0">
        <p className="settings-row-title">{t('settings.allowedBrowseRoots')}</p>
        <p className="settings-row-desc">{t('settings.allowedBrowseRootsDesc')}</p>
      </div>
      {roots && roots.length === 0 && (
        <p className="text-muted-foreground mt-2 text-xs">
          {t('settings.allowedBrowseRootsEmpty')}
        </p>
      )}
      {roots && roots.length > 0 && (
        <ul className="mt-2 flex flex-col gap-1" data-testid="settings-allowed-browse-roots">
          {roots.map((root) => (
            <li
              key={root.path}
              className="bg-muted/40 flex items-center gap-2 rounded-md px-2 py-1 text-xs"
            >
              <FolderOpen className="icon-sm text-muted-foreground shrink-0" />
              <span className="min-w-0 flex-1 truncate font-mono">{root.path}</span>
              {root.source === 'env' ? (
                <span className="text-muted-foreground shrink-0">
                  {t('settings.allowedBrowseRootsFromEnv')}
                </span>
              ) : (
                <TooltipIconButton
                  size="icon"
                  className="size-6 shrink-0"
                  tooltip={t('settings.allowedBrowseRootsRemove')}
                  disabled={removing === root.path}
                  onClick={() => void remove(root.path)}
                  data-testid={`settings-allowed-browse-root-remove-${root.path}`}
                >
                  <X className="icon-xs" />
                </TooltipIconButton>
              )}
            </li>
          ))}
        </ul>
      )}
    </SettingAnchor>
  );
}

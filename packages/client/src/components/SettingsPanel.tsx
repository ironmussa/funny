import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import {
  SettingsNavFilter,
  type OtherSettingsSurface,
} from '@/components/settings/SettingsNavFilter';
import {
  usePreferencesNavPages,
  useProjectSettingsNavPages,
} from '@/components/settings/use-settings-filter';
import { Sidebar, SidebarContent, SidebarHeader } from '@/components/ui/sidebar';
import { useUIStore } from '@/stores/ui-store';

/** The project settings page list of the settings dialog. */
export function SettingsPanelBody() {
  const { t } = useTranslation();
  const activeSettingsPage = useUIStore((s) => s.activeSettingsPage);
  const openPreferences = useUIStore((s) => s.openPreferences);
  const openProjectSettings = useUIStore((s) => s.openProjectSettings);

  // Which pages a member may open (project-admin / owner gating) is decided
  // by buildSettingsItems, behind this hook.
  const { selectedProjectId, pages } = useProjectSettingsNavPages();
  const preferencesPages = usePreferencesNavPages();
  const other = useMemo<OtherSettingsSurface>(
    () => ({
      scope: 'preferences',
      pages: preferencesPages,
      openPage: openPreferences,
    }),
    [preferencesPages, openPreferences],
  );

  return (
    <>
      {/* Header */}
      <SidebarHeader>
        <div className="flex items-center gap-2 px-2 py-1">
          <h1 className="text-sm font-medium">{t('settings.title')}</h1>
        </div>
      </SidebarHeader>

      {/* Menu list */}
      <SidebarContent inset="list">
        <SettingsNavFilter
          scope="project"
          pages={pages}
          activePageId={activeSettingsPage}
          openPage={(id) => openProjectSettings(selectedProjectId, id)}
          testIdPrefix="settings"
          other={other}
        />
      </SidebarContent>
    </>
  );
}

export function SettingsPanel() {
  return (
    <Sidebar collapsible="offcanvas">
      <SettingsPanelBody />
    </Sidebar>
  );
}

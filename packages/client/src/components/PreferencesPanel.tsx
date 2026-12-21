import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import {
  PREFERENCES_NAV_ITEMS,
  preferencesItemLabel,
  type GeneralPage,
} from '@/components/settings/preferences-items';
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

export {
  ADMIN_ONLY_PREFERENCES,
  PREFERENCES_NAV_ITEMS,
  type GeneralPage,
} from '@/components/settings/preferences-items';

export function preferencesPageLabel(page: GeneralPage, t: (key: string) => string): string {
  const item = PREFERENCES_NAV_ITEMS.find((i) => i.id === page);
  if (!item) return page;
  return preferencesItemLabel(item.label, t);
}

/** The Preferences page list of the settings dialog. */
export function PreferencesPanelBody() {
  const { t } = useTranslation();
  const activePreferencesPage = useUIStore((s) => s.activePreferencesPage);
  const openPreferences = useUIStore((s) => s.openPreferences);
  const openProjectSettings = useUIStore((s) => s.openProjectSettings);
  const pages = usePreferencesNavPages();
  const project = useProjectSettingsNavPages();

  // Project Settings only exist for a selected project, so the hint does too.
  const projectId = project.selectedProjectId;
  const other = useMemo<OtherSettingsSurface | null>(
    () =>
      projectId
        ? {
            scope: 'project',
            pages: project.pages,
            openPage: (id) => openProjectSettings(projectId, id),
          }
        : null,
    [projectId, project.pages, openProjectSettings],
  );

  return (
    <>
      <SidebarHeader>
        <div className="flex items-center gap-2 px-2 py-1">
          <h1 className="text-sm font-medium">{t('settings.title')}</h1>
        </div>
      </SidebarHeader>

      <SidebarContent inset="list">
        <SettingsNavFilter
          scope="preferences"
          pages={pages}
          activePageId={activePreferencesPage}
          openPage={openPreferences}
          testIdPrefix="preferences"
          other={other}
        />
      </SidebarContent>
    </>
  );
}

export function PreferencesPanel() {
  return (
    <Sidebar collapsible="offcanvas">
      <PreferencesPanelBody />
    </Sidebar>
  );
}

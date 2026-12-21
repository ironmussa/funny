import { lazy, Suspense, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';

import { PreferencesPanelBody } from '@/components/PreferencesPanel';
import { SettingsPanelBody } from '@/components/SettingsPanel';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Sidebar } from '@/components/ui/sidebar';
import { isSettingsPath } from '@/hooks/route-parser';
import { createClientLogger } from '@/lib/client-logger';
import { useSettingsFilterStore } from '@/stores/settings-filter-store';
import { useUIStore } from '@/stores/ui-store';

const log = createClientLogger('settings-dialog');

const GeneralSettingsView = lazy(() =>
  import('@/components/GeneralSettingsView').then((m) => ({ default: m.GeneralSettingsView })),
);
const SettingsDetailView = lazy(() =>
  import('@/components/SettingsDetailView').then((m) => ({ default: m.SettingsDetailView })),
);

/**
 * Settings and Preferences in a popup over the current view, like the thread
 * search: the page under it does not change. Opened through the ui-store
 * (`openPreferences`, `openProjectSettings`); an old settings URL is turned
 * into the same call by the route sync. A navigation from inside a page (a
 * link to a thread, for instance) closes it. Render it only while one of the
 * two is open.
 */
export function SettingsDialog() {
  const { t } = useTranslation();
  const projectSettingsOpen = useUIStore((s) => s.settingsOpen);

  useCloseOnNavigation();

  return (
    <Dialog open onOpenChange={(next) => !next && closeSettingsDialog()}>
      <DialogContent
        flush
        className="flex h-[85vh] max-w-6xl flex-row overflow-hidden"
        data-testid="settings-dialog"
      >
        <DialogTitle className="sr-only">{t('settings.title')}</DialogTitle>
        <div className="border-border flex w-64 shrink-0 flex-col border-r">
          <Sidebar collapsible="none" className="h-full w-full select-none">
            {projectSettingsOpen ? <SettingsPanelBody /> : <PreferencesPanelBody />}
          </Sidebar>
        </div>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <Suspense>
            {projectSettingsOpen ? <SettingsDetailView /> : <GeneralSettingsView />}
          </Suspense>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Close the dialog and forget its page filter. */
function closeSettingsDialog() {
  const ui = useUIStore.getState();
  log.info(
    { surface: ui.generalSettingsOpen ? 'preferences' : 'project' },
    'settings_dialog.close',
  );
  useSettingsFilterStore.getState().reset();
  ui.closeSettings();
}

/**
 * Close the dialog when the page under it navigates away (a link inside a
 * settings page). An old settings URL is redirected back while the dialog
 * opens, so the path is recorded only once it is no longer a settings URL.
 * The dialog is mounted only while it is open (`SettingsOverlay`).
 */
function useCloseOnNavigation() {
  const { pathname } = useLocation();
  const openedAt = useRef<string | null>(null);

  useEffect(() => {
    if (isSettingsPath(pathname)) return;
    if (openedAt.current === null) {
      openedAt.current = pathname;
      return;
    }
    if (openedAt.current !== pathname) closeSettingsDialog();
  }, [pathname]);
}

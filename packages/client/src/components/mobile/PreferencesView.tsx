import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';

import { PreferencesContent } from '@/components/general-settings/PreferencesContent';
import {
  buildPreferencesItems,
  PREFERENCES_NAV_ITEMS,
  preferencesItemLabel,
  type GeneralPage,
} from '@/components/settings/preferences-items';
import { parseRoute } from '@/hooks/route-parser';
import { useAuthStore } from '@/stores/auth-store';

import { MobileSettingsHeader, MobileSettingsList } from './MobileSettingsScreens';

/**
 * funny's own settings (Preferences) on mobile: the list of pages, and the page
 * opened from it, which is the same panel the desktop dialog shows. The URL says
 * which: `/?view=preferences` is the list, `/preferences/<page>` a page, so the
 * links to a page that desktop uses work here too.
 */
export function PreferencesView({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation();
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin');
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { orgSlug, preferencesPage } = parseRoute(pathname);
  const page = PREFERENCES_NAV_ITEMS.find((item) => item.id === preferencesPage);
  const title = t('settings.title');

  const setPage = (next: GeneralPage | null) => {
    const prefix = orgSlug ? `/${orgSlug}` : '';
    navigate(next ? `${prefix}/preferences/${next}` : `${prefix}/?view=preferences`);
  };

  if (page) {
    return (
      <>
        <MobileSettingsHeader
          root={title}
          current={preferencesItemLabel(page.label, t)}
          onBack={() => setPage(null)}
          onRoot={() => setPage(null)}
          testId="mobile-preferences-page"
        />
        <PreferencesContent activePreferencesPage={page.id} />
      </>
    );
  }

  const items = buildPreferencesItems({ isAdmin }).map((item) => ({
    ...item,
    label: preferencesItemLabel(item.label, t),
  }));
  return (
    <>
      <MobileSettingsHeader root={title} onBack={onBack} testId="mobile-preferences" />
      <MobileSettingsList items={items} onOpen={setPage} testId="mobile-preferences-nav" />
    </>
  );
}

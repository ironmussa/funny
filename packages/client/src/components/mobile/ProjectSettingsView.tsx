import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';

import {
  sandboxSettingsItem,
  settingsLabelKeys,
  type SettingsItemId,
} from '@/components/settings/items';
import { SettingsPageContent } from '@/components/settings/SettingsPageContent';
import {
  usePreferencesNavPages,
  useProjectSettingsNavPages,
  useSettingFocusScroll,
  useSettingsTranslators,
  type OtherSettingsSurface,
  type SettingsNavPage,
} from '@/components/settings/use-settings-filter';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useCanSteerProject, useProjects } from '@/data/projects/hooks';
import { parseRoute } from '@/hooks/route-parser';
import { useProjectStore } from '@/stores/project-store';

import { MobileSettingsHeader, MobileSettingsList } from './MobileSettingsScreens';

interface Props {
  projectId: string;
  onBack: () => void;
}

/** The project's pages as desktop lists them, plus the sandbox's own page after General. */
function useMobileProjectPages(projectId: string): SettingsNavPage[] {
  const { pages: projectPages } = useProjectSettingsNavPages(projectId);
  const { t: tr, tEn } = useSettingsTranslators();
  const canSteer = useCanSteerProject(projectId);
  return useMemo(() => {
    // Each member has their own sandbox; a viewer starts no threads, so has none.
    if (!canSteer) return projectPages;
    const { id, icon, label } = sandboxSettingsItem;
    const key = settingsLabelKeys[id];
    const sandboxPage = { id, icon, label: tr(key, label), labelEn: tEn(key, label) };
    const afterGeneral = projectPages.findIndex((item) => item.id === 'general') + 1;
    return projectPages.toSpliced(afterGeneral, 0, sandboxPage);
  }, [projectPages, canSteer, tr, tEn]);
}

/**
 * Mobile project settings. Two screens in one component: a list of every
 * project settings option, drilling into the specific page on tap (and back).
 * Each page reuses the SAME desktop panel via `SettingsPageContent`, just inside
 * a single-column mobile shell instead of the desktop two-pane layout.
 *
 * The page panels read the active project from `useProjectStore.selectedProjectId`,
 * which the settings panels need. We point the store
 * at this project on mount so the panels render the right project.
 */
export function ProjectSettingsView({ projectId, onBack }: Props) {
  const { t } = useTranslation();
  const projects = useProjects();
  const project = projects.find((p) => p.id === projectId);
  const location = useLocation();
  const navigate = useNavigate();
  const parsed = parseRoute(location.pathname);
  const candidate = parsed.settingsPage;
  // SAFETY: every key of settingsLabelKeys is a SettingsItemId, so a candidate that is one of its own keys is a SettingsItemId.
  const page =
    candidate && Object.hasOwn(settingsLabelKeys, candidate) ? (candidate as SettingsItemId) : null;
  const prefix = parsed.orgSlug ? `/${parsed.orgSlug}` : '';
  const setPage = (next: string | null) => {
    const base = `${prefix}/projects/${projectId}`;
    navigate(next ? `${base}/settings/${next}` : `${base}?view=settings`);
  };

  useEffect(() => {
    useProjectStore.setState({ selectedProjectId: projectId });
  }, [projectId]);

  const pages = useMobileProjectPages(projectId);
  const [query, setQuery] = useState('');
  useSettingFocusScroll();
  const preferences: OtherSettingsSurface = {
    scope: 'preferences',
    pages: usePreferencesNavPages(),
    openPage: (id) => navigate(`${prefix}/preferences/${id}`),
  };

  const settingsLabel = t('settings.title', 'Settings');

  // ── Detail screen: a single settings page ──
  if (page) {
    const label = t(settingsLabelKeys[page] ?? page);
    return (
      <>
        <MobileSettingsHeader
          root={project?.name || settingsLabel}
          current={label}
          onBack={() => setPage(null)}
          onRoot={() => setPage(null)}
          testId="mobile-project-settings-page"
        />
        <ScrollArea className="min-h-0 flex-1">
          <div className="px-3 py-4">
            <SettingsPageContent page={page} label={label} />
          </div>
        </ScrollArea>
      </>
    );
  }

  // ── List screen: all project settings options ──
  return (
    <>
      <MobileSettingsHeader
        root={settingsLabel}
        current={project?.name}
        onBack={onBack}
        testId="mobile-project-settings"
      />
      <MobileSettingsList
        scope="project"
        pages={pages}
        openPage={setPage}
        other={preferences}
        query={query}
        onQueryChange={setQuery}
        testId="mobile-settings-nav"
      />
    </>
  );
}

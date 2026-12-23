import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';

import {
  buildSettingsItems,
  sandboxSettingsItem,
  settingsLabelKeys,
  type SettingsItemId,
} from '@/components/settings/items';
import { SettingsPageContent } from '@/components/settings/SettingsPageContent';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useCanSteerProject, useProjects } from '@/data/projects/hooks';
import { parseRoute } from '@/hooks/route-parser';
import { useAuthStore } from '@/stores/auth-store';
import { useProjectStore } from '@/stores/project-store';

import { MobileSettingsHeader, MobileSettingsList } from './MobileSettingsScreens';

interface Props {
  projectId: string;
  onBack: () => void;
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
  const authUser = useAuthStore((s) => s.user);
  const location = useLocation();
  const navigate = useNavigate();
  const parsed = parseRoute(location.pathname);
  const candidate = parsed.settingsPage;
  // SAFETY: every key of settingsLabelKeys is a SettingsItemId, so a candidate that is one of its own keys is a SettingsItemId.
  const page =
    candidate && Object.hasOwn(settingsLabelKeys, candidate) ? (candidate as SettingsItemId) : null;
  const setPage = (next: SettingsItemId | null) => {
    const prefix = parsed.orgSlug ? `/${parsed.orgSlug}` : '';
    const base = `${prefix}/projects/${projectId}`;
    navigate(next ? `${base}/settings/${next}` : `${base}?view=settings`);
  };

  useEffect(() => {
    useProjectStore.setState({ selectedProjectId: projectId });
  }, [projectId]);

  // Same gating as the desktop sidebar: shared, server-owned tabs (project
  // defaults + startup commands) are admin-only; collaborators keep the rest.
  const isProjectAdmin =
    project?.role === 'owner' || project?.role === 'admin' || project?.userId === authUser?.id;

  const canSteer = useCanSteerProject(projectId);
  const pages = buildSettingsItems({
    selectedProjectId: projectId,
    isProjectAdmin,
    isProjectOwner: !!project && project.userId === authUser?.id,
  });
  // Each member has their own sandbox; a viewer starts no threads, so has none.
  const afterGeneral = pages.findIndex((item) => item.id === 'general') + 1;
  const items = canSteer ? pages.toSpliced(afterGeneral, 0, sandboxSettingsItem) : pages;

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
        items={items.map((item) => ({ ...item, label: t(settingsLabelKeys[item.id]) }))}
        onOpen={setPage}
        testId="mobile-settings-nav"
      />
    </>
  );
}

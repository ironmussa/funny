import { useEffect, type RefObject } from 'react';
import { useNavigate } from 'react-router-dom';

import { routableSettingsIds } from '@/components/settings/items';
import { buildPath } from '@/lib/url';
import { useUIStore } from '@/stores/ui-store';

import { parseRoute, type ParsedRoute } from './route-parser';

/**
 * Where an old settings URL goes once its dialog is open: the page the member
 * was on, unless project settings name another project (then that project).
 */
function settingsExitPath(parsed: ParsedRoute, prevPath: string | null): string {
  const projectId = parsed.settingsPage ? parsed.projectId : null;
  if (!projectId) return prevPath ?? '/';
  if (prevPath && parseRoute(prevPath).projectId === projectId) return prevPath;
  return `/projects/${projectId}`;
}

export function useViewRouteSync(
  initialized: boolean,
  parsed: ParsedRoute,
  prevNonSettingsPathRef: RefObject<string | null>,
) {
  const navigate = useNavigate();

  useEffect(() => {
    if (!initialized || !parsed.workflowsProjectId) return;
    const ui = useUIStore.getState();
    if (
      ui.settingsOpen ||
      ui.generalSettingsOpen ||
      ui.analyticsOpen ||
      ui.artifactsOpen ||
      ui.codeToursOpen ||
      ui.testRunnerOpen ||
      ui.automationInboxOpen ||
      ui.addProjectOpen ||
      ui.allThreadsProjectId
    ) {
      useUIStore.setState({
        settingsOpen: false,
        activeSettingsPage: null,
        generalSettingsOpen: false,
        activePreferencesPage: null,
        analyticsOpen: false,
        artifactsOpen: false,
        codeToursOpen: false,
        testRunnerOpen: false,
        automationInboxOpen: false,
        addProjectOpen: false,
        allThreadsProjectId: null,
      });
    }
  }, [initialized, parsed.workflowsProjectId]);

  // Settings and Preferences are a dialog over the current view: an old
  // settings URL (a bookmark, a link) opens it and goes back to the page under it.
  useEffect(() => {
    if (!initialized) return;
    if (!parsed.preferencesPage && !parsed.settingsPage) return;
    const ui = useUIStore.getState();
    if (parsed.preferencesPage) {
      // The GitHub App page is part of the GitHub page now; old links keep working.
      const page = parsed.preferencesPage === 'github-app' ? 'github' : parsed.preferencesPage;
      ui.openPreferences(page);
    } else if (parsed.settingsPage && routableSettingsIds.has(parsed.settingsPage)) {
      ui.openProjectSettings(parsed.projectId, parsed.settingsPage);
    }
    navigate(buildPath(settingsExitPath(parsed, prevNonSettingsPathRef.current)), {
      replace: true,
    });
  }, [initialized, parsed, navigate, prevNonSettingsPathRef]);

  useEffect(() => {
    if (!initialized) return;
    const ui = useUIStore.getState();
    if (parsed.inbox) {
      if (!ui.automationInboxOpen) ui.setAutomationInboxOpen(true);
      if (ui.allThreadsProjectId) ui.closeAllThreads();
    } else if (ui.automationInboxOpen) {
      ui.setAutomationInboxOpen(false);
    }
  }, [initialized, parsed.inbox]);

  useEffect(() => {
    if (!initialized) return;
    const ui = useUIStore.getState();
    if (parsed.analytics) {
      if (!ui.analyticsOpen) ui.setAnalyticsOpen(true);
      if (ui.allThreadsProjectId) ui.closeAllThreads();
    } else if (ui.analyticsOpen) {
      ui.setAnalyticsOpen(false);
    }
  }, [initialized, parsed.analytics]);

  useEffect(() => {
    if (!initialized) return;
    const ui = useUIStore.getState();
    if (parsed.artifacts) {
      if (!ui.artifactsOpen) ui.setArtifactsOpen(true);
      if (ui.allThreadsProjectId) ui.closeAllThreads();
    } else if (ui.artifactsOpen) {
      ui.setArtifactsOpen(false);
    }
  }, [initialized, parsed.artifacts]);

  useEffect(() => {
    if (!initialized) return;
    const ui = useUIStore.getState();
    if (parsed.codeTours) {
      if (!ui.codeToursOpen) ui.setCodeToursOpen(true);
      if (ui.allThreadsProjectId) ui.closeAllThreads();
    } else if (ui.codeToursOpen) {
      ui.setCodeToursOpen(false);
    }
  }, [initialized, parsed.codeTours]);

  useEffect(() => {
    if (!initialized) return;
    const ui = useUIStore.getState();
    // The grid is shown by its URL alone (`useGridOpen`); entering it only
    // clears what it replaces.
    if (parsed.liveColumns) ui.enterGrid();
  }, [initialized, parsed.liveColumns]);

  useEffect(() => {
    if (!initialized) return;
    const ui = useUIStore.getState();
    if (parsed.addProject) {
      if (!ui.addProjectOpen) ui.setAddProjectOpen(true);
    } else if (ui.addProjectOpen) {
      ui.setAddProjectOpen(false);
    }
  }, [initialized, parsed.addProject]);

  useEffect(() => {
    if (!initialized) return;
    const ui = useUIStore.getState();
    if (parsed.scratchNew) {
      if (!ui.newThreadIsScratch) ui.startNewScratchThread();
    } else if (ui.newThreadIsScratch && !parsed.threadId) {
      ui.cancelNewThread();
    }
  }, [initialized, parsed.scratchNew, parsed.threadId]);

  useEffect(() => {
    if (!initialized) return;
    const ui = useUIStore.getState();
    if (parsed.globalSearch) {
      ui.showGlobalSearch();
      if (ui.kanbanContext) ui.setKanbanContext(null);
    } else if (ui.allThreadsProjectId) {
      ui.closeAllThreads();
    }
  }, [initialized, parsed.globalSearch]);

  useEffect(() => {
    if (!initialized) return;
    const ui = useUIStore.getState();
    if (parsed.designId && parsed.projectId) {
      if (
        ui.designViewProjectId !== parsed.projectId ||
        ui.designViewDesignId !== parsed.designId
      ) {
        ui.setDesignView(parsed.projectId, parsed.designId);
      }
    } else if (ui.designViewDesignId) {
      ui.closeDesignView();
    }
  }, [initialized, parsed.designId, parsed.projectId]);

  useEffect(() => {
    if (!initialized) return;
    const ui = useUIStore.getState();
    if (parsed.designsList && parsed.projectId) {
      if (ui.designsListProjectId !== parsed.projectId) {
        ui.setDesignsListOpen(parsed.projectId);
      }
    } else if (ui.designsListProjectId) {
      ui.closeDesignsList();
    }
  }, [initialized, parsed.designsList, parsed.projectId]);
}

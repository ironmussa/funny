import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';

import { loadTemplates } from '@/data/templates/loaders';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { useGitStatusPolling } from '@/hooks/use-git-status-polling';
import { useGlobalShortcuts } from '@/hooks/use-global-shortcuts';
import { useGridOpen } from '@/hooks/use-grid-open';
import { useRefreshOnFocus } from '@/hooks/use-refresh-on-focus';
import { useRouteSync } from '@/hooks/use-route-sync';
import { useThreadHistoryTracker } from '@/hooks/use-thread-history-tracker';
import { useWS } from '@/hooks/use-ws';
import { useProjectStore } from '@/stores/project-store';
import { setAppNavigate, useThreadStore } from '@/stores/thread-store';
import { selectRightPaneOpen, useUIStore } from '@/stores/ui-store';

interface ShellState {
  designViewProjectId: string | null;
  designViewOpen: boolean;
  isFullScreenView: boolean;
  rightPaneVisible: boolean;

  // Forwarded to MainContentSwitcher
  generalSettingsOpen: boolean;
  settingsOpen: boolean;
  analyticsOpen: boolean;
  artifactsOpen: boolean;
  codeToursOpen: boolean;
  liveColumnsOpen: boolean;
  testRunnerOpen: boolean;
  automationInboxOpen: boolean;
  addProjectOpen: boolean;
  designsListOpen: boolean;
  allThreadsProjectId: string | null;
}

/**
 * Bundles every UI/store hook + mount-side effect that the App shell needs:
 *   - WebSocket connection, focus refresh, URL ↔ store sync, history tracking
 *   - Global keyboard shortcuts
 *   - loadProjects / loadTemplates on mount
 *   - document.title sync to selected project + branch
 *   - Right-pane visibility / full-screen view derivation
 *
 * Pulling these out drops App.tsx fan-out by ~10 edges (every store +
 * bootstrap hook moves into this single import).
 */
export function useAppShell(): ShellState {
  const navigate = useNavigate();
  const loadProjects = useProjectStore((s) => s.loadProjects);
  const loadScratchThreads = useThreadStore((s) => s.loadScratchThreads);
  const loadSharedThreads = useThreadStore((s) => s.loadSharedThreads);

  const reviewPaneOpen = useUIStore(selectRightPaneOpen);
  const settingsOpen = useUIStore((s) => s.settingsOpen);
  const generalSettingsOpen = useUIStore((s) => s.generalSettingsOpen);
  const allThreadsProjectId = useUIStore((s) => s.allThreadsProjectId);
  const automationInboxOpen = useUIStore((s) => s.automationInboxOpen);
  const addProjectOpen = useUIStore((s) => s.addProjectOpen);
  const analyticsOpen = useUIStore((s) => s.analyticsOpen);
  const artifactsOpen = useUIStore((s) => s.artifactsOpen);
  const codeToursOpen = useUIStore((s) => s.codeToursOpen);
  const liveColumnsOpen = useGridOpen();
  const designViewDesignId = useUIStore((s) => s.designViewDesignId);
  const designViewProjectId = useUIStore((s) => s.designViewProjectId);
  const designsListProjectId = useUIStore((s) => s.designsListProjectId);
  const testRunnerOpen = useUIStore((s) => s.testRunnerOpen);

  const designViewOpen = !!designViewDesignId;
  const designsListOpen = !!designsListProjectId;
  const isFullScreenView =
    settingsOpen ||
    generalSettingsOpen ||
    analyticsOpen ||
    artifactsOpen ||
    codeToursOpen ||
    liveColumnsOpen ||
    testRunnerOpen ||
    automationInboxOpen ||
    addProjectOpen ||
    designsListOpen ||
    designViewOpen ||
    !!allThreadsProjectId;
  const rightPaneVisible = reviewPaneOpen && !isFullScreenView;

  // Register navigate so the store can trigger navigation (e.g. from toasts)
  useEffect(() => {
    setAppNavigate(navigate);
  }, [navigate]);

  useWS();
  useRefreshOnFocus();
  useGitStatusPolling();
  useRouteSync();

  useEffect(() => {
    loadProjects();
    void loadTemplates();
    loadScratchThreads();
    loadSharedThreads();
  }, [loadProjects, loadScratchThreads, loadSharedThreads]);

  useDocumentTitle();

  const toggleCommandPalette = useUIStore((s) => s.toggleCommandPalette);
  const toggleFileSearch = useUIStore((s) => s.toggleFileSearch);
  const toggleTextSearch = useUIStore((s) => s.toggleTextSearch);
  useGlobalShortcuts(toggleCommandPalette, toggleFileSearch, toggleTextSearch);
  useThreadHistoryTracker();

  return {
    designViewProjectId: designViewProjectId ?? null,
    designViewOpen,
    isFullScreenView,
    rightPaneVisible,
    generalSettingsOpen,
    settingsOpen,
    analyticsOpen,
    artifactsOpen,
    codeToursOpen,
    liveColumnsOpen,
    testRunnerOpen,
    automationInboxOpen,
    addProjectOpen,
    designsListOpen,
    allThreadsProjectId: allThreadsProjectId ?? null,
  };
}

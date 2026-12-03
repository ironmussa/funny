import { lazy, useMemo } from 'react';
import { useLocation } from 'react-router-dom';

import { parseRoute } from '@/hooks/route-parser';
import { preloadAllThreadsView } from '@/platform/shortcut-target-preloads';
import { useUIStore } from '@/stores/ui-store';

// Lazy-load conditional views (bundle-conditional / bundle-dynamic-imports)
const AllThreadsView = lazy(preloadAllThreadsView);
const TestRunnerPane = lazy(() =>
  import('@/components/TestRunnerPane').then((m) => ({ default: m.TestRunnerPane })),
);
const SettingsDetailView = lazy(() =>
  import('@/components/SettingsDetailView').then((m) => ({ default: m.SettingsDetailView })),
);
const GeneralSettingsView = lazy(() =>
  import('@/components/GeneralSettingsView').then((m) => ({ default: m.GeneralSettingsView })),
);
const AddProjectView = lazy(() =>
  import('@/components/AddProjectView').then((m) => ({ default: m.AddProjectView })),
);
const AnalyticsView = lazy(() =>
  import('@/components/AnalyticsView').then((m) => ({ default: m.AnalyticsView })),
);
const WorkflowsView = lazy(() =>
  import('@/components/WorkflowsSettings').then((m) => ({ default: m.WorkflowsView })),
);
const ExternalClaudeSessionView = lazy(() =>
  import('@/components/ExternalClaudeSessionView').then((m) => ({
    default: m.ExternalClaudeSessionView,
  })),
);

/**
 * The single view drawn over the center, by priority: workflows, preferences,
 * project settings, analytics, an external session, the tests, add project,
 * all threads. The inbox is a board view and draws nothing here.
 */
export function FullScreenViewContent() {
  const { pathname } = useLocation();
  const { externalClaudeSessionId, workflowsProjectId } = useMemo(
    () => parseRoute(pathname),
    [pathname],
  );
  const generalSettingsOpen = useUIStore((s) => s.generalSettingsOpen);
  const settingsOpen = useUIStore((s) => s.settingsOpen);
  const analyticsOpen = useUIStore((s) => s.analyticsOpen);
  const testRunnerOpen = useUIStore((s) => s.testRunnerOpen);
  const automationInboxOpen = useUIStore((s) => s.automationInboxOpen);
  const addProjectOpen = useUIStore((s) => s.addProjectOpen);
  const allThreadsProjectId = useUIStore((s) => s.allThreadsProjectId);

  if (workflowsProjectId) return <WorkflowsView projectId={workflowsProjectId} />;
  if (generalSettingsOpen) return <GeneralSettingsView />;
  if (settingsOpen) return <SettingsDetailView />;
  if (analyticsOpen) return <AnalyticsView />;
  if (externalClaudeSessionId)
    return <ExternalClaudeSessionView sessionId={externalClaudeSessionId} />;
  if (testRunnerOpen) return <TestRunnerPane />;
  if (automationInboxOpen) return null;
  if (addProjectOpen) return <AddProjectView />;
  if (allThreadsProjectId) return <AllThreadsView />;
  return null;
}

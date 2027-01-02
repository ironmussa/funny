import { lazy, useMemo, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';

import { parseRoute, type ParsedRoute } from '@/hooks/route-parser';
import { useActiveView } from '@/hooks/use-active-view';
import type { SingleViewId } from '@/lib/views/registry';
import { preloadAllThreadsView } from '@/platform/shortcut-target-preloads';

// Lazy-load conditional views (bundle-conditional / bundle-dynamic-imports)
const AllThreadsView = lazy(preloadAllThreadsView);
const PulseView = lazy(() =>
  import('@/components/PulseView').then((m) => ({ default: m.PulseView })),
);
const TestRunnerPane = lazy(() =>
  import('@/components/TestRunnerPane').then((m) => ({ default: m.TestRunnerPane })),
);
const AddProjectView = lazy(() =>
  import('@/components/AddProjectView').then((m) => ({ default: m.AddProjectView })),
);
const AnalyticsView = lazy(() =>
  import('@/components/AnalyticsView').then((m) => ({ default: m.AnalyticsView })),
);
const ArtifactsView = lazy(() =>
  import('@/components/artifacts/ArtifactsView').then((m) => ({ default: m.ArtifactsView })),
);
const CodeToursView = lazy(() =>
  import('@/components/code-tour/CodeToursView').then((m) => ({ default: m.CodeToursView })),
);
const WorkflowsView = lazy(() =>
  import('@/components/WorkflowsSettings').then((m) => ({ default: m.WorkflowsView })),
);
const WorkflowsProjectPicker = lazy(() =>
  import('@/components/workflows/WorkflowsProjectPicker').then((m) => ({
    default: m.WorkflowsProjectPicker,
  })),
);
const ExternalClaudeSessionView = lazy(() =>
  import('@/components/ExternalClaudeSessionView').then((m) => ({
    default: m.ExternalClaudeSessionView,
  })),
);

type ViewRenderer = (route: ParsedRoute) => ReactNode;

/** Each single view's content; the route names the workflows' project and the external session. */
const SINGLE_VIEWS: Record<SingleViewId, ViewRenderer> = {
  pulse: () => <PulseView />,
  workflows: (route) =>
    route.workflowsProjectId ? (
      <WorkflowsView projectId={route.workflowsProjectId} />
    ) : (
      <WorkflowsProjectPicker />
    ),
  analytics: () => <AnalyticsView />,
  artifacts: () => <ArtifactsView />,
  'code-tours': () => <CodeToursView />,
  'external-session': (route) =>
    route.externalClaudeSessionId ? (
      <ExternalClaudeSessionView sessionId={route.externalClaudeSessionId} />
    ) : null,
  'add-project': () => <AddProjectView />,
  'all-threads': () => <AllThreadsView />,
};

/**
 * What is drawn over the center: the tests when they fill it, else the active
 * single view. `resolveActiveView` decides which view is active.
 */
export function FullScreenViewContent() {
  const view = useActiveView();
  const { pathname } = useLocation();
  const route = useMemo(() => parseRoute(pathname), [pathname]);
  if (view.testsInCenter) return <TestRunnerPane />;
  return view.def.kind === 'single' ? SINGLE_VIEWS[view.def.id](route) : null;
}

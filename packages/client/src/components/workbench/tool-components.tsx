import { type ComponentType, type ReactNode, createElement, lazy } from 'react';

import type { ToolId } from '@/lib/tool-panels/registry';

/**
 * What each workbench tool renders (openspec `unified-tool-workbench`). Kept
 * apart from the catalog (`lib/tool-panels/registry.ts`) so the catalog stays
 * plain data that tests and non-React code import without React.
 *
 * `instanceId` names the instance of a multi-instance tool (the browser);
 * singletons ignore it. The test runner replaces the main dock and the
 * terminal is a `bottom:` panel, so neither has a workbench component.
 */
export type ToolComponent = ComponentType<{ instanceId?: string }>;

const reviewPanel = (
  name: 'ChangesPanel' | 'GraphPanel' | 'StashPanel' | 'PRsPanel' | 'ActionsPanel' | 'IssuesPanel',
) =>
  lazy(() =>
    import('@/components/review-pane/panels/ChangesPanel').then((m) => ({ default: m[name] })),
  );

const TOOL_COMPONENTS: Readonly<Record<Exclude<ToolId, 'tests' | 'terminal'>, ToolComponent>> = {
  changes: reviewPanel('ChangesPanel'),
  walkthrough: lazy(() =>
    import('@/components/walkthrough/WalkthroughPane').then((m) => ({
      default: m.WalkthroughPane,
    })),
  ),
  history: reviewPanel('GraphPanel'),
  stash: reviewPanel('StashPanel'),
  worktrees: lazy(() =>
    import('@/components/review-pane/panels/WorktreesPanel').then((m) => ({
      default: m.WorktreesPanel,
    })),
  ),
  prs: reviewPanel('PRsPanel'),
  actions: reviewPanel('ActionsPanel'),
  'merge-queue': lazy(() =>
    import('@/components/review-pane/panels/MergeQueuePanel').then((m) => ({
      default: m.MergeQueuePanel,
    })),
  ),
  issues: reviewPanel('IssuesPanel'),
  files: lazy(() =>
    import('@/components/ProjectFilesPane').then((m) => ({ default: m.ProjectFilesPane })),
  ),
  browser: lazy(() =>
    import('@/components/browser-panel/BrowserPanel').then((m) => ({ default: m.BrowserPanel })),
  ),
  desktop: lazy(() => import('@/components/DesktopPane').then((m) => ({ default: m.DesktopPane }))),
  comments: lazy(() =>
    import('@/components/CommentsPane').then((m) => ({ default: m.CommentsPane })),
  ),
  activity: lazy(() =>
    import('@/components/ActivityPane').then((m) => ({ default: m.ActivityPane })),
  ),
  lanes: lazy(() =>
    import('@/components/factory-board/FactoryLanesPane').then((m) => ({
      default: m.FactoryLanesPane,
    })),
  ),
};

/** A workbench tool's content, or null for one that has none (the test runner). */
export function renderToolContent(id: ToolId, instanceId?: string): ReactNode {
  const component = toolComponent(id);
  return component ? createElement(component, { instanceId }) : null;
}

/**
 * The component of a workbench tool, or null for one that is not a `tool:` tab:
 * the test runner (a view) and the terminal (a `bottom:` panel, wherever it is).
 */
export function toolComponent(id: ToolId): ToolComponent | null {
  return id === 'tests' || id === 'terminal' ? null : TOOL_COMPONENTS[id];
}

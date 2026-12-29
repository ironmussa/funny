import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import type {
  WorkflowDefinitionResponse,
  WorkflowListResponse,
} from '@funny/shared/types/workflows';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';
import { ThemeProvider } from 'next-themes';
import * as React from 'react';
import { MemoryRouter } from 'react-router-dom';

const apiMocks = (() => ({
  listWorkflows: vi.fn(),
  getWorkflow: vi.fn(),
  validateWorkflow: vi.fn(),
  saveWorkflow: vi.fn(),
}))();

mock.module('@/lib/api', () => ({
  api: apiMocks,
}));

const runMocks = { list: vi.fn(), get: vi.fn(), start: vi.fn() };
mock.module('@/lib/api/workflow-runs', () => ({ workflowRunsApi: runMocks }));

const actualWorkflowsBrowser = { ...(await import('@funny/workflows/browser')) };
mock.module('@funny/workflows/browser', () => ({
  ...actualWorkflowsBrowser,
  serializeWorkflow: (workflow: { name: string }) => `name: ${workflow.name}\nnodes: []\n`,
  workflowToGraph: () => ({
    nodes: [
      {
        id: 'ask',
        type: 'workflowNode',
        position: { x: 0, y: 0 },
        data: {
          label: 'ask',
          actionType: 'notify',
          onError: 'fail',
          sourceNode: {
            id: 'ask',
            depends_on: [],
            on_error: 'fail',
            notify: { message: 'hi' },
          },
        },
      },
    ],
    edges: [],
  }),
}));

mock.module('@xyflow/react', () => {
  return {
    ReactFlowProvider: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    ReactFlow: ({
      nodes,
      children,
      forceColorMode,
    }: {
      nodes: Array<{ id: string; data: { label: string; runStatus?: string } }>;
      forceColorMode?: string;
      children: React.ReactNode;
    }) => (
      <div data-testid="workflow-graph" data-color-mode={forceColorMode}>
        {nodes.map((node) => (
          <button key={node.id} data-status={node.data.runStatus}>
            {node.data.label}
          </button>
        ))}
        {children}
      </div>
    ),
    Background: () => null,
    Controls: () => null,
    MiniMap: () => null,
    Handle: () => null,
    Position: { Left: 'left', Right: 'right' },
    addEdge: (edge: unknown, edges: unknown[]) => [...edges, edge],
    useNodesState: (initial: unknown[]) => {
      const [nodes, setNodes] = React.useState(initial);
      return [nodes, setNodes, vi.fn()];
    },
    useEdgesState: (initial: unknown[]) => {
      const [edges, setEdges] = React.useState(initial);
      return [edges, setEdges, vi.fn()];
    },
  };
});

const { WorkflowsSettings } = await import('@/components/WorkflowsSettings');
const { TooltipProvider } = await import('@/components/ui/tooltip');
const { createDataLayer } = await import('@/data/data-layer');
const { replaceDataLayer } = await import('@/data/runtime');
const { applyWorkflowRunEvent } = await import('@/data/workflow-runs/queries');
const { buildWorkflowRun, buildWorkflowStep } = await import('@/data/workflow-runs/testing');
const { useProjectStore } = await import('@/stores/project-store');
const { useThreadStore } = await import('@/stores/thread-store');

const listResponse: WorkflowListResponse = {
  workflows: [{ name: 'fusion', source: 'built-in', hasOverride: false }],
  warnings: [],
};

function definition(
  diagnostics: WorkflowDefinitionResponse['diagnostics'] = [],
): WorkflowDefinitionResponse {
  return {
    summary: { name: 'fusion', source: 'built-in', hasOverride: false, digest: 'd1' },
    yaml: 'name: fusion\nnodes:\n  - id: ask\n    notify: { message: hi }\n',
    parsed: {
      name: 'fusion',
      nodes: [
        {
          id: 'ask',
          depends_on: [],
          on_error: 'fail',
          notify: { message: 'hi' },
        },
      ],
    },
    graph: {
      nodes: [
        {
          id: 'ask',
          type: 'workflowNode',
          position: { x: 0, y: 0 },
          data: {
            label: 'ask',
            actionType: 'notify',
            onError: 'fail',
            sourceNode: {
              id: 'ask',
              depends_on: [],
              on_error: 'fail',
              notify: { message: 'hi' },
            },
          },
        },
      ],
      edges: [],
    },
    diagnostics,
  };
}

const renderView = (path = '/projects/project-1/workflows') =>
  render(
    <TooltipProvider>
      <MemoryRouter initialEntries={[path]}>
        <WorkflowsSettings />
      </MemoryRouter>
    </TooltipProvider>,
  );

describe('WorkflowsSettings', () => {
  beforeEach(() => {
    useProjectStore.setState({ selectedProjectId: 'project-1' });
    useThreadStore.setState({ selectedThreadId: 'thread-1' });
    apiMocks.listWorkflows.mockReset();
    apiMocks.getWorkflow.mockReset();
    apiMocks.validateWorkflow.mockReset();
    apiMocks.saveWorkflow.mockReset();
    for (const fn of Object.values(runMocks)) fn.mockReset();
    runMocks.list.mockReturnValue(okAsync([]));
    replaceDataLayer(createDataLayer({ userId: 'u1' }));
    apiMocks.listWorkflows.mockReturnValue(okAsync(listResponse));
    apiMocks.getWorkflow.mockReturnValue(okAsync(definition()));
    apiMocks.validateWorkflow.mockReturnValue(
      okAsync({
        ok: true,
        parsed: definition().parsed,
        graph: definition().graph,
        diagnostics: [],
      }),
    );
    apiMocks.saveWorkflow.mockReturnValue(okAsync({ ok: true, workflow: definition() }));
  });

  test('loads workflows and saves the selected YAML', async () => {
    renderView();

    await waitFor(() => {
      expect(screen.getByText('fusion')).toBeInTheDocument();
      expect(screen.getByText('ask')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() => {
      expect(apiMocks.saveWorkflow).toHaveBeenCalledWith(
        'project-1',
        'fusion',
        expect.stringContaining('name: fusion'),
      );
    });
  });

  // React Flow follows the operating system's color scheme unless it is told one.
  test.each([
    ['one-dark', 'dark'],
    ['sunrise', 'light'],
  ])('draws the graph in the color mode of the %s theme', async (theme, mode) => {
    render(
      <ThemeProvider attribute="class" storageKey={`test-${theme}`} defaultTheme={theme}>
        <MemoryRouter>
          <WorkflowsSettings />
        </MemoryRouter>
      </ThemeProvider>,
    );
    expect(await screen.findByTestId('workflow-graph')).toHaveAttribute('data-color-mode', mode);
  });

  test('blocks save when diagnostics are present', async () => {
    apiMocks.getWorkflow.mockReturnValue(
      okAsync(definition([{ path: 'nodes.0', message: 'invalid' }])),
    );

    renderView();

    await waitFor(() => {
      expect(screen.getByText(/nodes.0/)).toBeInTheDocument();
    });

    expect(screen.getByRole('button', { name: /save/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /run/i })).toBeDisabled();
  });

  test('shows warnings without blocking save or run', async () => {
    apiMocks.getWorkflow.mockReturnValue(
      okAsync(
        definition([
          {
            path: 'nodes.1.trigger_rule',
            message: '"judge" is skipped if "proposer-b" fails (on_error: continue).',
            severity: 'warning',
          },
        ]),
      ),
    );

    renderView();

    const warning = await screen.findByText(/nodes\.1\.trigger_rule/);
    expect(warning.closest('[data-severity]')).toHaveAttribute('data-severity', 'warning');
    expect(screen.getByRole('button', { name: /run/i })).toBeEnabled();
    const save = screen.getByRole('button', { name: /save/i });
    expect(save).toBeEnabled();

    fireEvent.click(save);
    await waitFor(() => expect(apiMocks.saveWorkflow).toHaveBeenCalled());
  });

  test('one error among warnings still blocks save and run', async () => {
    apiMocks.getWorkflow.mockReturnValue(
      okAsync(
        definition([
          { path: 'nodes.1.trigger_rule', message: 'skipped', severity: 'warning' },
          { path: 'nodes.0', message: 'invalid', severity: 'error' },
        ]),
      ),
    );

    renderView();

    await screen.findByText(/nodes\.0:/);
    expect(screen.getByRole('button', { name: /save/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /run/i })).toBeDisabled();
  });

  test('a page loaded during a run shows the state of every node, and follows it', async () => {
    const step = buildWorkflowStep({ id: 'ask', name: 'ask', status: 'running' });
    runMocks.get.mockReturnValue(
      okAsync(buildWorkflowRun({ id: 'r1', workflowName: 'fusion', steps: [step] })),
    );
    renderView('/projects/project-1/workflows?run=r1');

    const node = await screen.findByRole('button', { name: 'ask' });
    await waitFor(() => expect(node).toHaveAttribute('data-status', 'running'));

    runMocks.get.mockReturnValue(
      okAsync(
        buildWorkflowRun({
          id: 'r1',
          workflowName: 'fusion',
          status: 'completed',
          steps: [{ ...step, status: 'completed' }],
        }),
      ),
    );
    applyWorkflowRunEvent();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'ask' })).toHaveAttribute(
        'data-status',
        'completed',
      ),
    );
    // Following the run reads the run again, never the definition being edited.
    expect(apiMocks.getWorkflow).toHaveBeenCalledTimes(1);
  });

  test('a started run opens beside its workflow', async () => {
    runMocks.start.mockReturnValue(okAsync({ state: 'started', runId: 'r2' }));
    runMocks.get.mockReturnValue(okAsync(buildWorkflowRun({ id: 'r2', workflowName: 'fusion' })));
    renderView();
    await screen.findByRole('button', { name: 'ask' });
    fireEvent.click(screen.getByRole('button', { name: /^run$/i }));
    expect(await screen.findByTestId('workflow-run-cancel')).toBeInTheDocument();
    expect(runMocks.start).toHaveBeenCalledWith({
      id: 'thread-1',
      name: 'fusion',
      digest: 'd1',
      inputs: {},
    });
    fireEvent.click(screen.getByTestId('workflow-run-close'));
    await waitFor(() => expect(screen.queryByTestId('workflow-run-panel')).toBeNull());
  });
});

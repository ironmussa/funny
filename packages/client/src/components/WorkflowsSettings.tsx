import type { JsonObject } from '@funny/shared/json';
import { threadDisplayTitle } from '@funny/shared/thread-title';
import {
  isErrorDiagnostic,
  type WorkflowDefinitionResponse,
  type WorkflowDiagnostic,
  type WorkflowGraphDto,
  type WorkflowSummary,
} from '@funny/shared/types/workflows';
import {
  ACTION_KEYS,
  serializeWorkflow,
  workflowToGraph,
  type ParsedNode,
  type ParsedWorkflow,
  type WorkflowGraph,
} from '@funny/workflows/browser';
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  addEdge,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
} from '@xyflow/react';
import { AlertCircle, AlertTriangle, CircleDashed } from 'lucide-react';
import { useTheme } from 'next-themes';
import '@xyflow/react/dist/style.css';
import { useCallback, useEffect, useMemo, useState, useTransition } from 'react';
import { useTranslation } from 'react-i18next';

import { Input } from '@/components/ui/input';
import { LoadingState } from '@/components/ui/loading-state';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/toast';
import { invalidateProjectWorkflows } from '@/data/workflows/queries';
import { useResettableState } from '@/hooks/use-resettable-state';
import { api } from '@/lib/api';
import { runWorkflowOnThread } from '@/lib/run-workflow';
import { isLightTheme } from '@/lib/theme';
import { whilePending } from '@/lib/while-pending';
import { useProjectStore } from '@/stores/project-store';
import { useActiveThreadView } from '@/stores/thread-context';
import { useThreadStore } from '@/stores/thread-store';
import { useWorkflowRunStore } from '@/stores/workflow-run-store';

import { decorateGraph, WorkflowNodeView, type WorkflowNode } from './workflows/WorkflowNodeView';
import { WorkflowsHeader } from './workflows/WorkflowsHeader';
import { WorkflowsSidebar } from './workflows/WorkflowsSidebar';

const nodeTypes = { workflowNode: WorkflowNodeView };

interface WorkflowsViewProps {
  projectId?: string | null;
}

export function WorkflowsView({ projectId = null }: WorkflowsViewProps) {
  return (
    <ReactFlowProvider>
      <WorkflowsDesigner projectId={projectId} />
    </ReactFlowProvider>
  );
}

export function WorkflowsSettings() {
  return <WorkflowsView />;
}

/** The inputs typed for a run, or null (with a toast) when they are not JSON. */
function parseInputs(source: string): JsonObject | null {
  try {
    // SAFETY: not checked here on purpose; POST /workflows/:name/run validates inputs with z.record and refuses any other JSON value.
    return JSON.parse(source) as JsonObject;
  } catch {
    toast.error('Inputs must be valid JSON');
    return null;
  }
}

/** The thread a run goes to, or null when none is open. */
function runTarget(id: string | null, projectId: string | null | undefined) {
  return id && projectId ? { id, projectId } : null;
}

function threadLabel(thread: { title: string } | null | undefined, threadId: string | null) {
  return threadDisplayTitle(thread?.title, threadId ?? 'No thread');
}

function WorkflowsDesigner({ projectId }: { projectId: string | null }) {
  const { t } = useTranslation();
  const storeSelectedProjectId = useProjectStore((s) => s.selectedProjectId);
  const selectedProjectId = projectId ?? storeSelectedProjectId;
  const selectedThreadId = useThreadStore((s) => s.selectedThreadId);
  const { resolvedTheme } = useTheme();
  const activeThread = useActiveThreadView();
  const activeRunId = useWorkflowRunStore((s) => s.activeRunId);
  const runStates = useWorkflowRunStore((s) => (activeRunId ? s.runs[activeRunId] : undefined));
  const setActiveRun = useWorkflowRunStore((s) => s.setActiveRun);

  const [summaries, setSummaries] = useState<WorkflowSummary[]>([]);
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [definition, setDefinition] = useState<WorkflowDefinitionResponse | null>(null);
  const [parsed, setParsed] = useState<ParsedWorkflow | null>(null);
  const [source, setSource] = useState('');
  const [diagnostics, setDiagnostics] = useState<WorkflowDiagnostic[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [inputsSource, setInputsSource] = useState('{}');
  const [loading, setLoading] = useState(false);
  const [isPending, startTransition] = useTransition();

  const [nodes, setNodes, onNodesChange] = useNodesState<WorkflowNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);

  const selectedNode = useMemo(
    () => parsed?.nodes.find((node) => node.id === selectedNodeId) ?? null,
    [parsed, selectedNodeId],
  );

  const loadList = useCallback(async () => {
    if (!selectedProjectId) return;
    await whilePending(setLoading, async () => {
      const result = await api.listWorkflows(selectedProjectId);
      if (result.isOk()) {
        setSummaries(result.value.workflows);
        setSelectedName((current) => current ?? result.value.workflows[0]?.name ?? null);
      } else toast.error(result.error.message);
    });
  }, [selectedProjectId]);

  const loadWorkflow = useCallback(
    async (name: string) => {
      if (!selectedProjectId) return;
      await whilePending(setLoading, async () => {
        const result = await api.getWorkflow(selectedProjectId, name);
        if (result.isOk()) {
          applyDefinition(result.value, {
            setDefinition,
            setParsed,
            setSource,
            setDiagnostics,
            setNodes,
            setEdges,
            runStates,
            filter,
          });
          setSelectedNodeId(null);
        } else toast.error(result.error.message);
      });
    },
    [filter, runStates, selectedProjectId, setEdges, setNodes],
  );

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (selectedName) void loadWorkflow(selectedName);
  }, [loadWorkflow, selectedName]);

  useEffect(() => {
    if (!parsed) return;
    const graph = workflowToGraph(parsed);
    startTransition(() => {
      applyGraph(graph, setNodes, setEdges, runStates, filter);
    });
  }, [filter, parsed, runStates, setEdges, setNodes]);

  const refreshFromSource = useCallback(async () => {
    const result = await api.validateWorkflow(source);
    if (result.isErr()) {
      toast.error(result.error.message);
      return;
    }
    setDiagnostics(result.value.diagnostics);
    if (!result.value.ok || !result.value.parsed || !result.value.graph) return;
    // SAFETY: with ok true, POST /workflows/validate sets parsed to the workflowSchema result (a ParsedWorkflow) of parseWorkflowYaml.
    const nextParsed = result.value.parsed as ParsedWorkflow;
    setParsed(nextParsed);
    // SAFETY: the same response sets graph to workflowToGraph(parsed), a WorkflowGraph.
    applyGraph(result.value.graph as WorkflowGraph, setNodes, setEdges, runStates, filter);
  }, [filter, runStates, setEdges, setNodes, source]);

  // Warnings are shown but block nothing; only errors stop saving and running.
  const hasErrors = useMemo(() => diagnostics.some(isErrorDiagnostic), [diagnostics]);

  const saveWorkflow = useCallback(async () => {
    if (!selectedProjectId || !selectedName || hasErrors) return;
    const result = await api.saveWorkflow(selectedProjectId, selectedName, source);
    // The composers' `/` menu reads a cached list of this project's workflows.
    if (result.isOk()) invalidateProjectWorkflows(selectedProjectId);
    if (result.isErr()) {
      toast.error(result.error.message);
      return;
    }
    toast.success('Workflow saved');
    applyDefinition(result.value.workflow, {
      setDefinition,
      setParsed,
      setSource,
      setDiagnostics,
      setNodes,
      setEdges,
      runStates,
      filter,
    });
    void loadList();
  }, [
    filter,
    hasErrors,
    loadList,
    runStates,
    selectedName,
    selectedProjectId,
    setEdges,
    setNodes,
    source,
  ]);

  const runWorkflow = useCallback(async () => {
    const thread = runTarget(selectedThreadId, activeThread?.projectId ?? selectedProjectId);
    if (!selectedName || hasErrors || !thread) return;
    const inputs = parseInputs(inputsSource);
    if (!inputs) return;
    await runWorkflowOnThread(
      thread,
      selectedName,
      { inputs, digest: definition?.summary.digest },
      t,
      setActiveRun,
    );
  }, [
    activeThread?.projectId,
    definition?.summary.digest,
    hasErrors,
    inputsSource,
    selectedName,
    selectedProjectId,
    selectedThreadId,
    setActiveRun,
    t,
  ]);

  const cancelRun = useCallback(async () => {
    if (!activeRunId) return;
    const result = await api.cancelWorkflowRun(activeRunId);
    if (result.isErr()) toast.error(result.error.message);
    else toast.success('Cancel requested');
  }, [activeRunId]);

  const updateParsed = useCallback(
    (updater: (workflow: ParsedWorkflow) => ParsedWorkflow) => {
      if (!parsed) return;
      const next = updater(parsed);
      setParsed(next);
      setSource(serializeWorkflow(next));
      setDiagnostics([]);
      applyGraph(workflowToGraph(next), setNodes, setEdges, runStates, filter);
    },
    [filter, parsed, runStates, setEdges, setNodes],
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target) return;
      setEdges((eds) =>
        addEdge(
          {
            ...connection,
            id: `dependency:${connection.source}->${connection.target}`,
            label: 'depends_on',
          },
          eds,
        ),
      );
      updateParsed((workflow) => ({
        ...workflow,
        nodes: workflow.nodes.map((node) =>
          node.id === connection.target
            ? { ...node, depends_on: [...new Set([...node.depends_on, connection.source!])] }
            : node,
        ),
      }));
    },
    [setEdges, updateParsed],
  );

  if (!selectedProjectId) {
    return (
      <div className="flex h-full min-w-0 flex-1 items-center justify-center">
        <p className="text-muted-foreground text-sm">Select a project.</p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <WorkflowsHeader
        definition={definition}
        selectedName={selectedName}
        hasErrors={hasErrors}
        selectedThreadId={selectedThreadId}
        activeRunId={activeRunId}
        refreshFromSource={refreshFromSource}
        saveWorkflow={saveWorkflow}
        runWorkflow={runWorkflow}
        cancelRun={cancelRun}
      />

      <div className="flex min-h-0 flex-1">
        <WorkflowsSidebar
          summaries={summaries}
          selectedName={selectedName}
          filter={filter}
          onFilterChange={setFilter}
          onSelect={setSelectedName}
        />

        {loading ? (
          <LoadingState label="Loading workflows..." className="min-h-0 flex-1" />
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_360px] max-xl:grid-cols-1">
            <div className="min-h-0 overflow-hidden">
              <ReactFlow
                nodes={nodes}
                edges={edges}
                nodeTypes={nodeTypes}
                onNodesChange={onNodesChange}
                onEdgesChange={onEdgesChange}
                onConnect={onConnect}
                onNodeClick={(_, node) => setSelectedNodeId(node.id)}
                forceColorMode={isLightTheme(resolvedTheme) ? 'light' : 'dark'}
                fitView
              >
                <Background />
                <MiniMap pannable zoomable />
                <Controls />
              </ReactFlow>
            </div>
            <div className="border-border bg-background flex min-h-0 flex-col gap-3 overflow-auto border-l p-3 max-xl:border-t max-xl:border-l-0">
              <RunPanel
                threadLabel={threadLabel(activeThread, selectedThreadId)}
                inputsSource={inputsSource}
                onInputsChange={setInputsSource}
                activeRunId={activeRunId}
              />
              <Inspector node={selectedNode} workflow={parsed} onUpdate={updateParsed} />
              <SourcePanel
                source={source}
                diagnostics={diagnostics}
                pending={isPending}
                onSourceChange={setSource}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function RunPanel({
  threadLabel,
  inputsSource,
  activeRunId,
  onInputsChange,
}: {
  threadLabel: string;
  inputsSource: string;
  activeRunId: string | null;
  onInputsChange: (value: string) => void;
}) {
  return (
    <section className="border-border rounded-md border p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">Run</h3>
        <span className="text-muted-foreground max-w-44 truncate text-xs">
          {activeRunId ?? threadLabel}
        </span>
      </div>
      <Textarea
        value={inputsSource}
        onChange={(event) => onInputsChange(event.target.value)}
        spellCheck={false}
        mono
        textSize="xs"
        rows={4}
      />
    </section>
  );
}

function Inspector({
  node,
  workflow,
  onUpdate,
}: {
  node: ParsedNode | null;
  workflow: ParsedWorkflow | null;
  onUpdate: (updater: (workflow: ParsedWorkflow) => ParsedWorkflow) => void;
}) {
  const action = useMemo(() => (node ? actionOf(node) : null), [node]);
  const sourceKeys = [action, node?.loop, node?.retry];
  const initial = inspectorSources(node, action);
  const [actionSource, setActionSource] = useResettableState(initial.action, sourceKeys);
  const [retrySource, setRetrySource] = useResettableState(initial.retry, sourceKeys);
  const [loopSource, setLoopSource] = useResettableState(initial.loop, sourceKeys);

  if (!node || !workflow || !action) {
    return (
      <section className="border-border rounded-md border p-3">
        <h3 className="text-sm font-medium">Inspector</h3>
      </section>
    );
  }

  const updateNode = (patch: Partial<ParsedNode>) => {
    onUpdate((current) => ({
      ...current,
      nodes: current.nodes.map((item) => (item.id === node.id ? { ...item, ...patch } : item)),
    }));
  };

  const applyAction = () => {
    try {
      const value = JSON.parse(actionSource);
      onUpdate((current) => ({
        ...current,
        nodes: current.nodes.map((item) =>
          item.id === node.id ? { ...item, [action.type]: value } : item,
        ),
      }));
    } catch {
      toast.error('Action JSON is invalid');
    }
  };

  const changeActionType = (nextType: (typeof ACTION_KEYS)[number]) => {
    onUpdate((current) => ({
      ...current,
      nodes: current.nodes.map((item) => {
        if (item.id !== node.id) return item;
        const cleared = { ...item };
        for (const key of ACTION_KEYS) delete cleared[key];
        return { ...cleared, [nextType]: defaultActionValue(nextType) };
      }),
    }));
  };

  const applyJsonField = (field: 'retry' | 'loop', value: string) => {
    if (!value.trim()) {
      updateNode({ [field]: undefined });
      return;
    }
    try {
      updateNode({ [field]: JSON.parse(value) });
    } catch {
      toast.error(`${field} JSON is invalid`);
    }
  };

  return (
    <section className="border-border rounded-md border p-3">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">Inspector</h3>
        <span className="text-muted-foreground text-xs">{action.type}</span>
      </div>
      <div className="grid gap-2">
        <Input value={node.id} onChange={(event) => updateNode({ id: event.target.value })} />
        <Input
          value={node.depends_on.join(', ')}
          onChange={(event) =>
            updateNode({
              depends_on: event.target.value
                .split(',')
                .map((value) => value.trim())
                .filter(Boolean),
            })
          }
        />
        <Select
          value={action.type}
          // SAFETY: the items of this select are the entries of ACTION_KEYS.
          onValueChange={(value) => changeActionType(value as (typeof ACTION_KEYS)[number])}
        >
          <SelectTrigger aria-label="Action type" data-testid="workflow-inspector-action-type">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ACTION_KEYS.map((key) => (
              <SelectItem key={key} value={key}>
                {key}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Input
          value={node.when ?? ''}
          onChange={(event) => updateNode({ when: event.target.value || undefined })}
        />
        <Select
          value={node.on_error}
          onValueChange={(value) =>
            // SAFETY: the items of this select are 'fail', 'continue' and 'retry', the on_error enum values.
            updateNode({ on_error: value as ParsedNode['on_error'] })
          }
        >
          <SelectTrigger aria-label="Error handling" data-testid="workflow-inspector-on-error">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="fail">fail</SelectItem>
            <SelectItem value="continue">continue</SelectItem>
            <SelectItem value="retry">retry</SelectItem>
          </SelectContent>
        </Select>
        <Textarea
          value={actionSource}
          onChange={(event) => setActionSource(event.target.value)}
          onBlur={applyAction}
          spellCheck={false}
          mono
          textSize="xs"
          className="min-h-28"
        />
        <Textarea
          value={retrySource}
          onChange={(event) => setRetrySource(event.target.value)}
          onBlur={() => applyJsonField('retry', retrySource)}
          placeholder='{"max_attempts":2}'
          spellCheck={false}
          mono
          textSize="xs"
          className="min-h-20"
        />
        <Textarea
          value={loopSource}
          onChange={(event) => setLoopSource(event.target.value)}
          onBlur={() => applyJsonField('loop', loopSource)}
          placeholder='{"until":"done = true","back_to":"review"}'
          spellCheck={false}
          mono
          textSize="xs"
          className="min-h-20"
        />
      </div>
    </section>
  );
}

function SourcePanel({
  source,
  diagnostics,
  pending,
  onSourceChange,
}: {
  source: string;
  diagnostics: WorkflowDiagnostic[];
  pending: boolean;
  onSourceChange: (value: string) => void;
}) {
  return (
    <section className="border-border flex min-h-72 flex-1 flex-col rounded-md border">
      <div className="border-border flex items-center justify-between border-b px-3 py-2">
        <h3 className="text-sm font-medium">YAML</h3>
        {pending ? <Spinner icon={CircleDashed} tone="muted" /> : null}
      </div>
      <Textarea
        value={source}
        onChange={(event) => onSourceChange(event.target.value)}
        spellCheck={false}
        mono
        variant="bare"
        textSize="xs"
        className="min-h-64 flex-1 resize-none"
      />
      {diagnostics.length > 0 ? (
        <div className="border-border max-h-28 overflow-auto border-t p-2">
          {diagnostics.map((diagnostic) => (
            <div
              key={`${diagnostic.path}-${diagnostic.message}`}
              data-severity={isErrorDiagnostic(diagnostic) ? 'error' : 'warning'}
              className={`flex gap-2 text-xs ${
                isErrorDiagnostic(diagnostic) ? 'text-destructive' : 'text-status-warning'
              }`}
            >
              {isErrorDiagnostic(diagnostic) ? (
                <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
              ) : (
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              )}
              <span>
                {diagnostic.path}: {diagnostic.message}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}

function applyDefinition(
  definition: WorkflowDefinitionResponse,
  setters: {
    setDefinition: (value: WorkflowDefinitionResponse) => void;
    setParsed: (value: ParsedWorkflow) => void;
    setSource: (value: string) => void;
    setDiagnostics: (value: WorkflowDiagnostic[]) => void;
    setNodes: ReturnType<typeof useNodesState<WorkflowNode>>[1];
    setEdges: ReturnType<typeof useEdgesState<Edge>>[1];
    runStates: ReturnType<typeof useWorkflowRunStore.getState>['runs'][string] | undefined;
    filter: string;
  },
) {
  // SAFETY: the runtime fills parsed with the catalog entry's workflow (definitionOf), already parsed with workflowSchema.
  const parsed = definition.parsed as ParsedWorkflow;
  setters.setDefinition(definition);
  setters.setParsed(parsed);
  setters.setSource(definition.yaml);
  setters.setDiagnostics(definition.diagnostics);
  applyGraph(
    definition.graph,
    setters.setNodes,
    setters.setEdges,
    setters.runStates,
    setters.filter,
  );
}

function applyGraph(
  graph: WorkflowGraph | WorkflowGraphDto,
  setNodes: ReturnType<typeof useNodesState<WorkflowNode>>[1],
  setEdges: ReturnType<typeof useEdgesState<Edge>>[1],
  runStates: ReturnType<typeof useWorkflowRunStore.getState>['runs'][string] | undefined,
  filter: string,
) {
  const { nodes, edges } = decorateGraph(graph, runStates, filter);
  setNodes(nodes);
  setEdges(edges);
}

/** The JSON text of the inspector's action, retry and loop editors. */
interface InspectorSources {
  action: string;
  retry: string;
  loop: string;
}

/** The JSON text the inspector's editors start from for a node. */
function inspectorSources(
  node: ParsedNode | null,
  action: { value: unknown } | null,
): InspectorSources {
  return {
    action: JSON.stringify(action?.value ?? {}, null, 2),
    retry: node?.retry ? JSON.stringify(node.retry, null, 2) : '',
    loop: node?.loop ? JSON.stringify(node.loop, null, 2) : '',
  };
}

/** A node's action: the field that holds it, and its value. */
interface NodeAction {
  type: keyof ParsedNode;
  value: unknown;
}

function actionOf(node: ParsedNode): NodeAction {
  for (const key of ACTION_KEYS) {
    const value = node[key];
    if (value !== undefined) return { type: key, value };
  }
  return { type: 'notify', value: {} };
}

/** The starting value of each action when the editor switches a node to it. */
const DEFAULT_ACTION_VALUES: Record<(typeof ACTION_KEYS)[number], JsonObject> = {
  spawn_agent: { prompt: '' },
  run_command: { command: '' },
  bash: { command: '' },
  git_commit: { message: '' },
  git_push: {},
  create_pr: { title: '' },
  notify: { message: '' },
  set_status: { value: '' },
  set_stage: { value: '' },
  wait_ci: {},
  merge: {},
  approval: { message: '' },
  pipeline: { name: '' },
  regression_proof: {},
  review: {},
  triage: {},
  spec: {},
  integrate: {},
};

function defaultActionValue(actionType: (typeof ACTION_KEYS)[number]): JsonObject {
  return { ...DEFAULT_ACTION_VALUES[actionType] };
}

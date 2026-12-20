import type {
  CodeTourCodeRef,
  CodeTourDocument,
  CodeTourProgress,
} from '@funny/shared/contracts/code-tour';
import {
  codeTourNoteCount,
  codeTourReferencedFiles,
  codeTourRiskCount,
} from '@funny/shared/contracts/code-tour';
import {
  AlertTriangle,
  BookOpenCheck,
  CheckCircle2,
  GitBranch,
  Info,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';

import { MermaidBlock } from '@/components/MermaidBlock';
import { useReviewPaneContext } from '@/components/review-pane/ReviewPaneStateContext';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/loading-state';
import { ScrollArea } from '@/components/ui/scroll-area';
import { toast } from '@/components/ui/toast';
import { useCodeTour } from '@/data/code-tours/hooks';
import { setCodeTourCache } from '@/data/code-tours/queries';
import { codeToursApi } from '@/lib/api/code-tours';
import { cn } from '@/lib/utils';
import { useInternalEditorStore } from '@/stores/internal-editor-store';
import { useReviewPaneStore } from '@/stores/review-pane-store';

import { requestCodeTourFromAgent } from './code-tour-prompt';
import { CodeTourRiskCallout, CodeTourStepCard } from './CodeTourStepCard';
import { InteractiveFlowDiagram } from './InteractiveFlowDiagram';

function CodeTourBranchLine({
  baseBranch,
  headBranch,
  fallbackBranch,
}: {
  baseBranch?: string;
  headBranch?: string;
  fallbackBranch?: string;
}) {
  if (!baseBranch && !headBranch) return null;
  const head = headBranch ?? fallbackBranch ?? 'HEAD';
  const label = baseBranch ? `${head} → ${baseBranch}` : head;
  return (
    <div className="text-muted-foreground text-2xs flex items-center gap-1 font-mono">
      <GitBranch className="h-3 w-3 shrink-0" />
      <span className="truncate">{label}</span>
    </div>
  );
}

function CodeTourTitleBar({
  doc,
  version,
  fallbackBranch,
  requesting,
  readOnly,
  onRegenerate,
  onDelete,
}: {
  doc: CodeTourDocument;
  version: number;
  fallbackBranch?: string;
  requesting: boolean;
  readOnly: boolean;
  onRegenerate: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <h2 className="text-foreground truncate text-sm font-semibold">{doc.title}</h2>
          <Badge variant="outline" size="xs">
            v{version}
          </Badge>
          {doc.prNumber && (
            <Badge variant="secondary" size="xs">
              PR #{doc.prNumber}
            </Badge>
          )}
        </div>
        <CodeTourBranchLine
          baseBranch={doc.baseBranch}
          headBranch={doc.headBranch}
          fallbackBranch={fallbackBranch}
        />
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={onRegenerate}
          disabled={requesting || readOnly}
          aria-label="Regenerate code tour with agent"
        >
          <RefreshCw className={cn('icon-xs', requesting && 'animate-spin')} />
        </Button>
        {!readOnly && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onDelete}
            aria-label="Delete code tour"
          >
            <Trash2 className="icon-xs" />
          </Button>
        )}
      </div>
    </div>
  );
}

function CodeTourProgressBar({
  reviewedSteps,
  totalSteps,
  reviewedFiles,
  totalFiles,
  riskCount,
  noteCount,
  filter,
  onFilterChange,
}: {
  reviewedSteps: number;
  totalSteps: number;
  reviewedFiles: number;
  totalFiles: number;
  riskCount: number;
  noteCount: number;
  filter: 'all' | 'remaining';
  onFilterChange: (filter: 'all' | 'remaining') => void;
}) {
  const pct = totalSteps > 0 ? Math.round((reviewedSteps / totalSteps) * 100) : 0;

  return (
    <div className="space-y-1.5">
      <div className="text-2xs flex items-center justify-between gap-2">
        <div className="text-muted-foreground flex items-center gap-2.5">
          <span className="inline-flex items-center gap-1">
            <CheckCircle2 className="text-primary h-3 w-3" />
            <strong className="text-foreground tabular-nums">
              {reviewedSteps}/{totalSteps}
            </strong>{' '}
            steps
          </span>
          {totalFiles > 0 && (
            <span className="tabular-nums">
              <strong className="text-foreground">
                {reviewedFiles}/{totalFiles}
              </strong>{' '}
              files
            </span>
          )}
          {riskCount > 0 && (
            <span className="text-status-warning inline-flex items-center gap-1">
              <AlertTriangle className="h-3 w-3" />
              {riskCount} {riskCount === 1 ? 'risk' : 'risks'}
            </span>
          )}
          {noteCount > 0 && (
            <span className="text-muted-foreground inline-flex items-center gap-1">
              <Info className="h-3 w-3" />
              {noteCount} {noteCount === 1 ? 'note' : 'notes'}
            </span>
          )}
        </div>
        <div className="bg-muted text-2xs inline-flex rounded-md p-0.5">
          <button
            type="button"
            onClick={() => onFilterChange('all')}
            className={cn(
              'rounded px-1.5 py-0.5 transition-colors',
              filter === 'all'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            All
          </button>
          <button
            type="button"
            onClick={() => onFilterChange('remaining')}
            className={cn(
              'rounded px-1.5 py-0.5 transition-colors',
              filter === 'remaining'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            Remaining
          </button>
        </div>
      </div>
      <progress
        value={pct}
        max={100}
        aria-label={`Review progress ${pct}%`}
        className="[&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary [&::-moz-progress-bar]:bg-primary h-1.5 w-full overflow-hidden rounded-full [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-value]:rounded-full"
      />
    </div>
  );
}

function CodeTourEmptyState({
  requesting,
  readOnly,
  activeGeneratorId,
  onGenerate,
}: {
  requesting: boolean;
  readOnly: boolean;
  activeGeneratorId: string | null;
  onGenerate: () => void;
}) {
  return (
    <div className="flex h-full items-center justify-center p-6" data-testid="code-tour-empty">
      <div className="flex max-w-sm flex-col items-center gap-3 text-center">
        <div className="bg-muted flex h-10 w-10 items-center justify-center rounded-full">
          <BookOpenCheck className="text-muted-foreground h-5 w-5" />
        </div>
        <div className="space-y-1">
          <h3 className="text-foreground text-sm font-semibold">No code tour yet</h3>
          <p className="text-muted-foreground text-xs leading-relaxed">
            Ask the agent to inspect this branch&apos;s diff and build a guided code tour with
            interactive flow diagrams, real <span className="font-mono">file:line</span> jumps, and
            risk callouts.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          onClick={onGenerate}
          disabled={requesting || readOnly}
          data-testid="code-tour-generate-button"
        >
          <Sparkles className="mr-1.5 h-3.5 w-3.5" />
          {requesting ? 'Launching thread…' : 'Generate Code Tour'}
        </Button>
        {activeGeneratorId && (
          <p className="text-muted-foreground text-2xs">
            Building in dedicated thread <span className="font-mono">{activeGeneratorId}</span>…
          </p>
        )}
      </div>
    </div>
  );
}

function CodeTourBody({
  doc,
  visibleSteps,
  selectedFile,
  checkedStepSet,
  checkedFileSet,
  diffCache,
  loadDiffForFile,
  onToggleStep,
  onToggleFile,
  onJumpToRef,
}: {
  doc: CodeTourDocument;
  visibleSteps: CodeTourDocument['steps'];
  selectedFile: string | null;
  checkedStepSet: ReadonlySet<string>;
  checkedFileSet: ReadonlySet<string>;
  diffCache: Map<string, string>;
  loadDiffForFile: (path: string) => Promise<void>;
  onToggleStep: (stepId: string) => void;
  onToggleFile: (path: string) => void;
  onJumpToRef: (ref: CodeTourCodeRef) => void;
}) {
  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="space-y-4 p-3">
        <p className="text-muted-foreground text-xs leading-relaxed whitespace-pre-wrap">
          {doc.summary}
        </p>

        {doc.risks.length > 0 && (
          <section className="space-y-1.5">
            <h3 className="text-muted-foreground text-2xs font-semibold tracking-wide uppercase">
              Risks &amp; Callouts
            </h3>
            <div className="space-y-1.5">
              {doc.risks.map((risk) => (
                <CodeTourRiskCallout key={risk.id} risk={risk} onJumpToRef={onJumpToRef} />
              ))}
            </div>
          </section>
        )}

        {doc.overviewFlow && (
          <InteractiveFlowDiagram
            diagram={doc.overviewFlow}
            selectedPath={selectedFile}
            onSelectRef={onJumpToRef}
          />
        )}

        {doc.overviewMermaid && (
          <section className="space-y-1">
            {doc.overviewMermaid.title && (
              <h3 className="text-muted-foreground text-2xs font-semibold tracking-wide uppercase">
                {doc.overviewMermaid.title}
              </h3>
            )}
            <MermaidBlock chart={doc.overviewMermaid.chart} />
          </section>
        )}

        <section className="space-y-2">
          <h3 className="text-muted-foreground text-2xs font-semibold tracking-wide uppercase">
            Guided Steps
          </h3>
          {visibleSteps.length === 0 ? (
            <div className="border-border text-muted-foreground rounded-md border border-dashed px-3 py-4 text-center text-xs">
              All steps have been marked as reviewed.
            </div>
          ) : (
            visibleSteps.map((step) => (
              <CodeTourStepCard
                key={step.id}
                step={step}
                index={doc.steps.findIndex((s) => s.id === step.id)}
                checked={checkedStepSet.has(step.id)}
                checkedFiles={checkedFileSet}
                onToggleStep={onToggleStep}
                onToggleFile={onToggleFile}
                onJumpToRef={onJumpToRef}
                diffCache={diffCache}
                loadDiffForFile={loadDiffForFile}
              />
            ))
          )}
        </section>
      </div>
    </ScrollArea>
  );
}

function toggleInList(list: readonly string[], item: string): string[] {
  const next = new Set(list);
  if (next.has(item)) next.delete(item);
  else next.add(item);
  return [...next];
}

function useCodeTourActions(
  threadId: string | undefined,
  codeTour: ReturnType<typeof useCodeTour>['codeTour'],
  ctx: ReturnType<typeof useReviewPaneContext>,
) {
  const [requesting, setRequesting] = useState(false);
  const [generatorThreadId, setGeneratorThreadId] = useState<string | null>(null);
  const [launchedAtVersion, setLaunchedAtVersion] = useState<number>(0);

  const persistProgress = useCallback(
    async (next: CodeTourProgress) => {
      if (!threadId || !codeTour) return;
      setCodeTourCache(threadId, { ...codeTour, progress: next });
      const res = await codeToursApi.updateProgress(threadId, next);
      if (res.isOk()) {
        setCodeTourCache(threadId, res.value);
      } else {
        setCodeTourCache(threadId, codeTour);
        toast.error('Failed to save review progress', { description: res.error.message });
      }
    },
    [threadId, codeTour],
  );

  const handleToggleStep = useCallback(
    (stepId: string) => {
      if (!codeTour) return;
      void persistProgress({
        ...codeTour.progress,
        checkedStepIds: toggleInList(codeTour.progress.checkedStepIds, stepId),
      });
    },
    [codeTour, persistProgress],
  );

  const handleToggleFile = useCallback(
    (path: string) => {
      if (!codeTour) return;
      void persistProgress({
        ...codeTour.progress,
        checkedFiles: toggleInList(codeTour.progress.checkedFiles, path),
      });
    },
    [codeTour, persistProgress],
  );

  const handleJumpToRef = useCallback(
    (ref: CodeTourCodeRef) => {
      const hasWorkingTreeDiff = ctx.summaries.some((s) => s.path === ref.path);
      if (hasWorkingTreeDiff) {
        useReviewPaneStore
          .getState()
          .setJumpTarget({ path: ref.path, line: ref.startLine ?? null });
        ctx.setSelectedFile(ref.path);
        ctx.setExpandedFile(ref.path);
        void ctx.loadDiffForFile(ref.path);
        return;
      }
      const isAbsolute = ref.path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(ref.path);
      const fullPath =
        isAbsolute || !ctx.basePath
          ? ref.path
          : `${ctx.basePath.replace(/\/$/, '')}/${ref.path.replace(/^\//, '')}`;
      void useInternalEditorStore.getState().openFile(fullPath, { line: ref.startLine });
    },
    [ctx],
  );

  const handleRequestGenerate = useCallback(() => {
    if (!threadId || requesting) return;
    setRequesting(true);
    setLaunchedAtVersion(codeTour?.version ?? 0);
    void requestCodeTourFromAgent({
      threadId,
      baseBranch: ctx.baseBranch,
      headBranch: ctx.threadBranch ?? ctx.currentBranch,
    })
      .then((spawnedId) => {
        if (spawnedId) setGeneratorThreadId(spawnedId);
      })
      .finally(() => {
        setRequesting(false);
      });
  }, [threadId, requesting, codeTour?.version, ctx]);

  const handleDelete = useCallback(async () => {
    if (!threadId) return;
    const res = await codeToursApi.remove(threadId);
    if (res.isOk()) {
      setCodeTourCache(threadId, null);
      toast.success('Code tour deleted');
    } else {
      toast.error('Failed to delete code tour', { description: res.error.message });
    }
  }, [threadId]);

  const activeGeneratorId =
    generatorThreadId && (codeTour?.version ?? 0) <= launchedAtVersion ? generatorThreadId : null;

  return {
    requesting,
    activeGeneratorId,
    handleToggleStep,
    handleToggleFile,
    handleJumpToRef,
    handleRequestGenerate,
    handleDelete,
  };
}

export function CodeTourPane() {
  const ctx = useReviewPaneContext();
  const threadId = ctx.effectiveThreadId;
  const { codeTour, isLoading } = useCodeTour(threadId);
  const [filter, setFilter] = useState<'all' | 'remaining'>('all');
  const actions = useCodeTourActions(threadId, codeTour, ctx);

  const referencedFiles = useMemo(
    () => (codeTour ? codeTourReferencedFiles(codeTour.document) : []),
    [codeTour],
  );
  const checkedStepSet = useMemo(
    () => new Set(codeTour?.progress.checkedStepIds ?? []),
    [codeTour],
  );
  const checkedFileSet = useMemo(() => new Set(codeTour?.progress.checkedFiles ?? []), [codeTour]);

  if (!threadId) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <EmptyState
          icon={BookOpenCheck}
          title="Open a thread to view its code tour"
          description="Code tours are scoped to a thread and link directly into its Changes diff."
        />
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <LoadingState label="Loading code tour…" />
      </div>
    );
  }

  if (!codeTour) {
    return (
      <CodeTourEmptyState
        requesting={actions.requesting}
        readOnly={ctx.viewerReadOnly}
        activeGeneratorId={actions.activeGeneratorId}
        onGenerate={actions.handleRequestGenerate}
      />
    );
  }

  const { document: doc } = codeTour;
  const visibleSteps =
    filter === 'remaining' ? doc.steps.filter((s) => !checkedStepSet.has(s.id)) : doc.steps;

  return (
    <div className="flex h-full w-full flex-col text-xs" data-testid="code-tour-pane">
      <div className="border-border shrink-0 space-y-2 border-b px-3 py-2.5">
        <CodeTourTitleBar
          doc={doc}
          version={codeTour.version}
          fallbackBranch={ctx.threadBranch}
          requesting={actions.requesting}
          readOnly={ctx.viewerReadOnly}
          onRegenerate={actions.handleRequestGenerate}
          onDelete={() => void actions.handleDelete()}
        />
        <CodeTourProgressBar
          reviewedSteps={checkedStepSet.size}
          totalSteps={doc.steps.length}
          reviewedFiles={checkedFileSet.size}
          totalFiles={referencedFiles.length}
          riskCount={codeTourRiskCount(doc)}
          noteCount={codeTourNoteCount(doc)}
          filter={filter}
          onFilterChange={setFilter}
        />
      </div>

      <CodeTourBody
        doc={doc}
        visibleSteps={visibleSteps}
        selectedFile={ctx.selectedFile}
        checkedStepSet={checkedStepSet}
        checkedFileSet={checkedFileSet}
        diffCache={ctx.diffCache}
        loadDiffForFile={ctx.loadDiffForFile}
        onToggleStep={actions.handleToggleStep}
        onToggleFile={actions.handleToggleFile}
        onJumpToRef={actions.handleJumpToRef}
      />
    </div>
  );
}

import type {
  CodeTourCodeRef,
  CodeTourDocument,
  CodeTourProgress,
  CodeTourRecord,
} from '@funny/shared/contracts/code-tour';
import { AlertTriangle, BookOpenCheck, RefreshCw, Sparkles } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';

import { MermaidBlock } from '@/components/MermaidBlock';
import { resolveBasePath } from '@/components/review-pane/resolve-base-path';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/loading-state';
import { ScrollArea } from '@/components/ui/scroll-area';
import { toast } from '@/components/ui/toast';
import { useCodeTour, useCodeTours } from '@/data/code-tours/hooks';
import { refreshCodeTours, setCodeTourCache } from '@/data/code-tours/queries';
import { useProjects } from '@/data/projects/hooks';
import { useProjectScope } from '@/hooks/use-project-scope';
import { codeToursApi, type CodeTourListItem } from '@/lib/api/code-tours';
import { useThreadById } from '@/lib/thread-selectors';
import { cn } from '@/lib/utils';
import { useInternalEditorStore } from '@/stores/internal-editor-store';
import { useThreadStore } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';

import { requestCodeTourFromAgent } from './code-tour-prompt';
import { CodeTourDetailHeader, type LayoutMode } from './CodeTourDetailHeader';
import { CodeTourRiskCallout, CodeTourStepCard } from './CodeTourStepCard';
import { InteractiveFlowDiagram } from './InteractiveFlowDiagram';

const EMPTY_DIFF_CACHE = new Map<string, string>();
const NOOP_LOAD_DIFF = async () => {};

function toggleInList(list: readonly string[], item: string): string[] {
  const next = new Set(list);
  if (next.has(item)) next.delete(item);
  else next.add(item);
  return [...next];
}

function resolveFilePath(basePath: string, refPath: string): string {
  const isAbsolute = refPath.startsWith('/') || /^[A-Za-z]:[\\/]/.test(refPath);
  if (isAbsolute || !basePath) return refPath;
  return `${basePath.replace(/\/$/, '')}/${refPath.replace(/^\//, '')}`;
}

function TourListItem({
  item,
  selected,
  onSelect,
}: {
  item: CodeTourListItem;
  selected: boolean;
  onSelect: (threadId: string) => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={() => onSelect(item.threadId)}
        data-testid={`code-tour-item-${item.id}`}
        className={cn(
          'hover:bg-accent flex w-full flex-col gap-1 rounded-md px-2.5 py-2 text-left transition-colors',
          selected && 'bg-accent',
        )}
      >
        <div className="flex items-center justify-between gap-1.5">
          <span className="text-foreground truncate text-xs font-medium">{item.title}</span>
          <Badge variant="outline" size="xs">
            v{item.version}
          </Badge>
        </div>
        <div className="text-muted-foreground text-2xs flex items-center gap-2 tabular-nums">
          <span>
            {item.reviewedStepCount}/{item.stepCount} steps
          </span>
          {item.riskCount > 0 && (
            <span className="text-status-warning inline-flex items-center gap-0.5">
              <AlertTriangle className="h-2.5 w-2.5" />
              {item.riskCount}
            </span>
          )}
          {item.prNumber && <span className="font-mono">PR #{item.prNumber}</span>}
        </div>
      </button>
    </li>
  );
}

function StepsColumn({
  doc,
  visibleSteps,
  checkedStepSet,
  checkedFileSet,
  onToggleStep,
  onToggleFile,
  onJumpToRef,
}: {
  doc: CodeTourDocument;
  visibleSteps: CodeTourDocument['steps'];
  checkedStepSet: ReadonlySet<string>;
  checkedFileSet: ReadonlySet<string>;
  onToggleStep: (stepId: string) => void;
  onToggleFile: (path: string) => void;
  onJumpToRef: (ref: CodeTourCodeRef) => void;
}) {
  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="space-y-4 p-4">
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
                diffCache={EMPTY_DIFF_CACHE}
                loadDiffForFile={NOOP_LOAD_DIFF}
              />
            ))
          )}
        </section>
      </div>
    </ScrollArea>
  );
}

function DetailWorkspace({
  record,
  mode,
  filter,
  onToggleStep,
  onToggleFile,
  onJumpToRef,
}: {
  record: CodeTourRecord;
  mode: LayoutMode;
  filter: 'all' | 'remaining';
  onToggleStep: (id: string) => void;
  onToggleFile: (path: string) => void;
  onJumpToRef: (ref: CodeTourCodeRef) => void;
}) {
  const { document: doc, progress } = record;
  const checkedStepSet = new Set(progress.checkedStepIds);
  const checkedFileSet = new Set(progress.checkedFiles);
  const visibleSteps =
    filter === 'remaining' ? doc.steps.filter((s) => !checkedStepSet.has(s.id)) : doc.steps;

  if (mode === 'canvas' && doc.overviewFlow) {
    return (
      <div className="min-h-0 flex-1 p-3">
        <InteractiveFlowDiagram diagram={doc.overviewFlow} onSelectRef={onJumpToRef} fillHeight />
      </div>
    );
  }

  if (mode === 'split' && doc.overviewFlow) {
    return (
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="border-border min-h-[320px] flex-1 border-b p-3 lg:min-h-0 lg:w-[55%] lg:border-r lg:border-b-0">
          <InteractiveFlowDiagram diagram={doc.overviewFlow} onSelectRef={onJumpToRef} fillHeight />
        </div>
        <div className="flex min-h-0 flex-1 flex-col lg:w-[45%]">
          <StepsColumn
            doc={doc}
            visibleSteps={visibleSteps}
            checkedStepSet={checkedStepSet}
            checkedFileSet={checkedFileSet}
            onToggleStep={onToggleStep}
            onToggleFile={onToggleFile}
            onJumpToRef={onJumpToRef}
          />
        </div>
      </div>
    );
  }

  return (
    <StepsColumn
      doc={doc}
      visibleSteps={visibleSteps}
      checkedStepSet={checkedStepSet}
      checkedFileSet={checkedFileSet}
      onToggleStep={onToggleStep}
      onToggleFile={onToggleFile}
      onJumpToRef={onJumpToRef}
    />
  );
}

function EmptyThreadTour({
  requesting,
  onGenerate,
}: {
  requesting: boolean;
  onGenerate: () => void;
}) {
  return (
    <div className="flex h-full flex-1 items-center justify-center p-6">
      <div className="flex max-w-sm flex-col items-center gap-3 text-center">
        <BookOpenCheck className="text-muted-foreground h-8 w-8" />
        <div className="space-y-1">
          <h3 className="text-foreground text-sm font-semibold">No code tour for this thread</h3>
          <p className="text-muted-foreground text-xs">
            Launch a dedicated background thread to inspect the diff and build an interactive Code
            Tour canvas.
          </p>
        </div>
        <Button type="button" size="sm" onClick={onGenerate} disabled={requesting}>
          <Sparkles className="mr-1.5 h-3.5 w-3.5" />
          {requesting ? 'Launching thread…' : 'Generate Code Tour'}
        </Button>
      </div>
    </div>
  );
}

function CodeTourDetailPanel({ threadId }: { threadId: string }) {
  const { codeTour, isLoading } = useCodeTour(threadId);
  const [userMode, setUserMode] = useState<LayoutMode | null>(null);
  const [filter, setFilter] = useState<'all' | 'remaining'>('all');
  const [requesting, setRequesting] = useState(false);

  const projects = useProjects();
  const lightThread = useThreadById(threadId);
  const basePath = useMemo(
    () => resolveBasePath({ lightThread, threadProjectId: codeTour?.projectId, projects }),
    [lightThread, codeTour?.projectId, projects],
  );

  const persistProgress = useCallback(
    async (next: CodeTourProgress) => {
      if (!codeTour) return;
      setCodeTourCache(threadId, { ...codeTour, progress: next });
      const res = await codeToursApi.updateProgress(threadId, next);
      if (res.isOk()) setCodeTourCache(threadId, res.value);
      else {
        setCodeTourCache(threadId, codeTour);
        toast.error('Failed to save progress', { description: res.error.message });
      }
    },
    [threadId, codeTour],
  );

  const handleJumpToRef = useCallback(
    (ref: CodeTourCodeRef) => {
      void useInternalEditorStore
        .getState()
        .openFile(resolveFilePath(basePath, ref.path), { line: ref.startLine });
    },
    [basePath],
  );

  const handleRegenerate = useCallback(() => {
    if (requesting) return;
    setRequesting(true);
    void requestCodeTourFromAgent({
      threadId,
      baseBranch: codeTour?.document.baseBranch,
      headBranch: codeTour?.document.headBranch,
      prNumber: codeTour?.document.prNumber,
    }).finally(() => setRequesting(false));
  }, [requesting, threadId, codeTour]);

  const handleDelete = useCallback(async () => {
    const res = await codeToursApi.remove(threadId);
    if (res.isOk()) {
      setCodeTourCache(threadId, null);
      toast.success('Code tour deleted');
    } else {
      toast.error('Failed to delete code tour', { description: res.error.message });
    }
  }, [threadId]);

  if (isLoading) {
    return (
      <div className="flex h-full flex-1 items-center justify-center">
        <LoadingState label="Loading code tour…" />
      </div>
    );
  }

  if (!codeTour) {
    return <EmptyThreadTour requesting={requesting} onGenerate={handleRegenerate} />;
  }

  const effectiveMode: LayoutMode =
    userMode ?? (codeTour.document.overviewFlow ? 'split' : 'steps');

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <CodeTourDetailHeader
        record={codeTour}
        mode={effectiveMode}
        filter={filter}
        requesting={requesting}
        onModeChange={setUserMode}
        onFilterChange={setFilter}
        onRegenerate={handleRegenerate}
        onDelete={() => void handleDelete()}
      />
      <DetailWorkspace
        record={codeTour}
        mode={effectiveMode}
        filter={filter}
        onToggleStep={(id) =>
          void persistProgress({
            ...codeTour.progress,
            checkedStepIds: toggleInList(codeTour.progress.checkedStepIds, id),
          })
        }
        onToggleFile={(path) =>
          void persistProgress({
            ...codeTour.progress,
            checkedFiles: toggleInList(codeTour.progress.checkedFiles, path),
          })
        }
        onJumpToRef={handleJumpToRef}
      />
    </div>
  );
}

function ToursContent({
  shown,
  isLoading,
  selectedThreadId,
  onSelectThread,
}: {
  shown: CodeTourListItem[] | undefined;
  isLoading: boolean;
  selectedThreadId: string | null;
  onSelectThread: (threadId: string) => void;
}) {
  if (isLoading && !shown) return <LoadingState label="Loading code tours…" />;
  if (!selectedThreadId && (!shown || shown.length === 0)) {
    return (
      <EmptyState
        icon={BookOpenCheck}
        title="No code tours yet"
        description="Open a thread with git changes and generate a Code Tour to explore it on an interactive 2D canvas."
      />
    );
  }
  return (
    <div className="flex min-h-0 flex-1">
      {shown && shown.length > 0 && (
        <ScrollArea variant="divided-end" className="w-64 shrink-0">
          <ul className="flex flex-col gap-0.5 p-2">
            {shown.map((item) => (
              <TourListItem
                key={item.id}
                item={item}
                selected={item.threadId === selectedThreadId}
                onSelect={onSelectThread}
              />
            ))}
          </ul>
        </ScrollArea>
      )}
      {selectedThreadId && <CodeTourDetailPanel threadId={selectedThreadId} />}
    </div>
  );
}

export function CodeToursView() {
  const scope = useProjectScope();
  const { tours, isLoading } = useCodeTours();
  const requestedThreadId = useUIStore((s) => s.selectedCodeTourThreadId);
  const setRequestedThreadId = useUIStore((s) => s.setSelectedCodeTourThreadId);
  const activeThreadId = useThreadStore((s) => s.selectedThreadId);
  const [generating, setGenerating] = useState(false);

  const shown = useMemo(() => {
    if (!tours || scope.projectIds.length === 0) return tours;
    const allowed = new Set(scope.projectIds);
    return tours.filter((item) => item.projectId !== null && allowed.has(item.projectId));
  }, [tours, scope.projectIds]);

  const selectedThreadId = requestedThreadId ?? shown?.[0]?.threadId ?? activeThreadId ?? null;

  const handleGenerateForActive = () => {
    if (!activeThreadId || generating) return;
    setGenerating(true);
    setRequestedThreadId(activeThreadId);
    void requestCodeTourFromAgent({ threadId: activeThreadId }).finally(() => setGenerating(false));
  };

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col" data-testid="code-tours-view">
      <div className="border-border flex items-center gap-3 border-b px-4 py-3">
        <h2 className="flex min-w-0 flex-1 items-center gap-2 text-sm font-medium">
          <BookOpenCheck className="icon-sm text-muted-foreground" />
          Code Tours
        </h2>
        <Button variant="ghost" size="sm" onClick={() => refreshCodeTours()}>
          <RefreshCw className="icon-sm" />
          Refresh
        </Button>
        {activeThreadId && (
          <Button size="sm" onClick={handleGenerateForActive} disabled={generating}>
            <Sparkles className="icon-sm" />
            {generating ? 'Launching…' : 'Generate for active thread'}
          </Button>
        )}
      </div>

      <ToursContent
        shown={shown}
        isLoading={isLoading}
        selectedThreadId={selectedThreadId}
        onSelectThread={setRequestedThreadId}
      />
    </div>
  );
}

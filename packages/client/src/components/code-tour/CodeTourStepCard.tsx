import type {
  CodeTourCodeRef,
  CodeTourRisk,
  CodeTourSeverity,
  CodeTourStep,
} from '@funny/shared/contracts/code-tour';
import { formatCodeRef } from '@funny/shared/contracts/code-tour';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileCode2,
  Info,
} from 'lucide-react';
import { useState } from 'react';

import { MermaidBlock } from '@/components/MermaidBlock';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { LoadingState } from '@/components/ui/loading-state';
import { VirtualDiff } from '@/components/VirtualDiff';
import { cn } from '@/lib/utils';

import { InteractiveFlowDiagram } from './InteractiveFlowDiagram';

interface CodeTourStepCardProps {
  step: CodeTourStep;
  index: number;
  checked: boolean;
  checkedFiles: ReadonlySet<string>;
  onToggleStep: (stepId: string) => void;
  onToggleFile: (path: string) => void;
  onJumpToRef: (ref: CodeTourCodeRef) => void;
  diffCache: Map<string, string>;
  loadDiffForFile: (path: string) => Promise<void>;
}

function SeverityIcon({ severity }: { severity: CodeTourSeverity }) {
  if (severity === 'critical') {
    return <AlertCircle className="text-destructive mt-0.5 h-3.5 w-3.5 shrink-0" />;
  }
  if (severity === 'warning') {
    return <AlertTriangle className="text-status-warning mt-0.5 h-3.5 w-3.5 shrink-0" />;
  }
  return <Info className="text-muted-foreground mt-0.5 h-3.5 w-3.5 shrink-0" />;
}

const SEVERITY_CONTAINER: Record<CodeTourSeverity, string> = {
  critical: 'border-destructive/40 bg-destructive/10 text-foreground',
  warning: 'border-status-warning/30 bg-status-warning/10 text-foreground',
  info: 'border-border bg-muted/40 text-foreground',
};

export function CodeTourRiskCallout({
  risk,
  onJumpToRef,
}: {
  risk: CodeTourRisk;
  onJumpToRef: (ref: CodeTourCodeRef) => void;
}) {
  return (
    <div
      className={cn(
        'flex items-start gap-2 rounded-md border px-2.5 py-2 text-xs',
        SEVERITY_CONTAINER[risk.severity],
      )}
      data-testid={`code-tour-risk-${risk.id}`}
    >
      <SeverityIcon severity={risk.severity} />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-medium">{risk.title}</span>
          {risk.ref && (
            <button
              type="button"
              onClick={() => onJumpToRef(risk.ref!)}
              className="text-primary hover:bg-primary/10 text-2xs inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono transition-colors"
            >
              <FileCode2 className="h-3 w-3" />
              {formatCodeRef(risk.ref)}
            </button>
          )}
        </div>
        <p className="text-muted-foreground leading-relaxed">{risk.detail}</p>
      </div>
    </div>
  );
}

function CodeRefChip({
  codeRef,
  isOpen,
  fileChecked,
  onToggleFile,
  onToggleDiff,
  onJumpToRef,
}: {
  codeRef: CodeTourCodeRef;
  isOpen: boolean;
  fileChecked: boolean;
  onToggleFile: (path: string) => void;
  onToggleDiff: (ref: CodeTourCodeRef) => void;
  onJumpToRef: (ref: CodeTourCodeRef) => void;
}) {
  return (
    <div
      className={cn(
        'border-border bg-muted/40 text-2xs flex w-full min-w-0 items-center overflow-hidden rounded-md border',
        isOpen && 'border-primary/60 bg-primary/5',
      )}
    >
      <button
        type="button"
        onClick={() => onToggleFile(codeRef.path)}
        aria-label={fileChecked ? 'Mark file unreviewed' : 'Mark file reviewed'}
        className={cn(
          'border-border hover:bg-muted flex h-6 w-6 shrink-0 items-center justify-center border-r transition-colors',
          fileChecked ? 'text-primary' : 'text-muted-foreground/50',
        )}
      >
        <Check className="h-3 w-3" />
      </button>
      <button
        type="button"
        onClick={() => onToggleDiff(codeRef)}
        className="hover:bg-muted/70 flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1 text-left transition-colors"
        aria-label={`Toggle inline diff for ${codeRef.path}`}
      >
        <FileCode2 className="text-muted-foreground h-3 w-3 shrink-0" />
        <span className="text-foreground min-w-0 flex-1 truncate font-mono">
          {formatCodeRef(codeRef)}
        </span>
        {codeRef.label && (
          <span className="text-muted-foreground max-w-[40%] shrink-0 truncate font-sans">
            ({codeRef.label})
          </span>
        )}
      </button>
      <button
        type="button"
        onClick={() => onJumpToRef(codeRef)}
        aria-label={`Open ${codeRef.path} in Changes diff viewer`}
        className="border-border text-muted-foreground hover:bg-muted hover:text-foreground flex h-6 w-6 shrink-0 items-center justify-center border-l transition-colors"
      >
        <ExternalLink className="h-3 w-3" />
      </button>
    </div>
  );
}

function InlineDiffPreview({
  path,
  targetLine,
  loading,
  diff,
  onOpenInChanges,
  onHide,
}: {
  path: string;
  targetLine: number | null;
  loading: boolean;
  diff: string | undefined;
  onOpenInChanges: () => void;
  onHide: () => void;
}) {
  return (
    <div className="border-border overflow-hidden rounded-md border">
      <div className="border-border bg-muted/30 flex items-center justify-between border-b px-2.5 py-1">
        <span className="text-foreground text-2xs truncate font-mono">{path}</span>
        <div className="flex items-center gap-1">
          <Button type="button" variant="ghost" size="xs" onClick={onOpenInChanges}>
            <ExternalLink className="mr-1 h-3 w-3" />
            {diff ? 'Open in Diff' : 'Open file'}
          </Button>
          <Button type="button" variant="ghost" size="xs" onClick={onHide}>
            Hide
          </Button>
        </div>
      </div>
      <div className="max-h-[320px] overflow-auto">
        {loading ? (
          <div className="py-6">
            <LoadingState label="Loading diff…" />
          </div>
        ) : diff ? (
          <VirtualDiff
            unifiedDiff={diff}
            filePath={path}
            viewMode="unified"
            targetLine={targetLine}
            className="h-[280px]"
          />
        ) : (
          <div className="text-muted-foreground px-3 py-4 text-xs">
            No uncommitted diff for this file. Use &ldquo;Open file&rdquo; to inspect it directly in
            the editor.
          </div>
        )}
      </div>
    </div>
  );
}

function StepRefsSection({
  refs,
  checkedFiles,
  openDiffPath,
  loadingPath,
  diffCache,
  onToggleFile,
  onToggleInlineDiff,
  onCloseDiff,
  onJumpToRef,
}: {
  refs: CodeTourCodeRef[];
  checkedFiles: ReadonlySet<string>;
  openDiffPath: string | null;
  loadingPath: string | null;
  diffCache: Map<string, string>;
  onToggleFile: (path: string) => void;
  onToggleInlineDiff: (ref: CodeTourCodeRef) => void;
  onCloseDiff: () => void;
  onJumpToRef: (ref: CodeTourCodeRef) => void;
}) {
  if (refs.length === 0) return null;
  const openRef = openDiffPath ? refs.find((r) => r.path === openDiffPath) : undefined;
  return (
    <div className="space-y-2">
      <div className="flex flex-col gap-1.5">
        {refs.map((ref) => (
          <CodeRefChip
            key={`${ref.path}:${ref.startLine ?? ''}:${ref.endLine ?? ''}:${ref.label ?? ''}`}
            codeRef={ref}
            isOpen={openDiffPath === ref.path}
            fileChecked={checkedFiles.has(ref.path)}
            onToggleFile={onToggleFile}
            onToggleDiff={onToggleInlineDiff}
            onJumpToRef={onJumpToRef}
          />
        ))}
      </div>

      {openDiffPath && (
        <InlineDiffPreview
          path={openDiffPath}
          targetLine={openRef?.startLine ?? null}
          loading={loadingPath === openDiffPath}
          diff={diffCache.get(openDiffPath)}
          onOpenInChanges={() => onJumpToRef(openRef ?? { path: openDiffPath })}
          onHide={onCloseDiff}
        />
      )}
    </div>
  );
}

function CodeTourStepBody({
  step,
  checkedFiles,
  openDiffPath,
  loadingPath,
  diffCache,
  onToggleFile,
  onToggleInlineDiff,
  onCloseDiff,
  onJumpToRef,
}: {
  step: CodeTourStep;
  checkedFiles: ReadonlySet<string>;
  openDiffPath: string | null;
  loadingPath: string | null;
  diffCache: Map<string, string>;
  onToggleFile: (path: string) => void;
  onToggleInlineDiff: (ref: CodeTourCodeRef) => void;
  onCloseDiff: () => void;
  onJumpToRef: (ref: CodeTourCodeRef) => void;
}) {
  return (
    <div className="border-border/60 space-y-3 border-t px-3 py-2.5">
      <p className="text-muted-foreground text-xs leading-relaxed whitespace-pre-wrap">
        {step.summary}
      </p>

      <StepRefsSection
        refs={step.refs}
        checkedFiles={checkedFiles}
        openDiffPath={openDiffPath}
        loadingPath={loadingPath}
        diffCache={diffCache}
        onToggleFile={onToggleFile}
        onToggleInlineDiff={onToggleInlineDiff}
        onCloseDiff={onCloseDiff}
        onJumpToRef={onJumpToRef}
      />

      {step.flow && (
        <InteractiveFlowDiagram
          diagram={step.flow}
          selectedPath={openDiffPath}
          onSelectRef={onJumpToRef}
        />
      )}

      {step.mermaid && (
        <div className="space-y-1">
          {step.mermaid.title && (
            <div className="text-muted-foreground text-2xs font-medium">{step.mermaid.title}</div>
          )}
          <MermaidBlock chart={step.mermaid.chart} />
        </div>
      )}

      {step.callouts && step.callouts.length > 0 && (
        <div className="space-y-1.5">
          {step.callouts.map((callout) => (
            <CodeTourRiskCallout key={callout.id} risk={callout} onJumpToRef={onJumpToRef} />
          ))}
        </div>
      )}
    </div>
  );
}

function StepHeaderRow({
  step,
  index,
  checked,
  expanded,
  onToggleStep,
  onToggleExpand,
}: {
  step: CodeTourStep;
  index: number;
  checked: boolean;
  expanded: boolean;
  onToggleStep: () => void;
  onToggleExpand: () => void;
}) {
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <div className="flex items-start gap-2.5 px-3 py-2.5">
      <Checkbox
        checked={checked}
        onCheckedChange={onToggleStep}
        aria-label={`Mark step ${index + 1} reviewed`}
        className="mt-0.5"
        data-testid={`code-tour-step-check-${step.id}`}
      />
      <button
        type="button"
        onClick={onToggleExpand}
        className="flex min-w-0 flex-1 items-start gap-1.5 text-left"
      >
        <Chevron className="text-muted-foreground mt-0.5 h-3.5 w-3.5 shrink-0" />
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          <span className="text-muted-foreground text-2xs font-mono">
            {String(index + 1).padStart(2, '0')}
          </span>
          <span className={cn('text-foreground text-xs font-semibold', checked && 'line-through')}>
            {step.title}
          </span>
          {step.category && (
            <Badge variant="secondary" size="xs">
              {step.category}
            </Badge>
          )}
          {step.refs.length > 0 && (
            <span className="text-muted-foreground text-2xs">
              {step.refs.length} {step.refs.length === 1 ? 'ref' : 'refs'}
            </span>
          )}
        </div>
      </button>
    </div>
  );
}

export function CodeTourStepCard({
  step,
  index,
  checked,
  checkedFiles,
  onToggleStep,
  onToggleFile,
  onJumpToRef,
  diffCache,
  loadDiffForFile,
}: CodeTourStepCardProps) {
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const expanded = userExpanded ?? !checked;
  const [openDiffPath, setOpenDiffPath] = useState<string | null>(null);
  const [loadingPath, setLoadingPath] = useState<string | null>(null);

  const handleToggleInlineDiff = (ref: CodeTourCodeRef) => {
    if (openDiffPath === ref.path) {
      setOpenDiffPath(null);
      return;
    }
    setOpenDiffPath(ref.path);
    if (!diffCache.has(ref.path)) {
      setLoadingPath(ref.path);
      void loadDiffForFile(ref.path).finally(() => {
        setLoadingPath((cur) => (cur === ref.path ? null : cur));
      });
    }
  };

  return (
    <div
      className={cn(
        'border-border bg-card rounded-lg border transition-colors',
        checked && 'opacity-75',
      )}
      data-testid={`code-tour-step-${step.id}`}
    >
      <StepHeaderRow
        step={step}
        index={index}
        checked={checked}
        expanded={expanded}
        onToggleStep={() => onToggleStep(step.id)}
        onToggleExpand={() => setUserExpanded(!expanded)}
      />

      {expanded && (
        <CodeTourStepBody
          step={step}
          checkedFiles={checkedFiles}
          openDiffPath={openDiffPath}
          loadingPath={loadingPath}
          diffCache={diffCache}
          onToggleFile={onToggleFile}
          onToggleInlineDiff={handleToggleInlineDiff}
          onCloseDiff={() => setOpenDiffPath(null)}
          onJumpToRef={onJumpToRef}
        />
      )}
    </div>
  );
}

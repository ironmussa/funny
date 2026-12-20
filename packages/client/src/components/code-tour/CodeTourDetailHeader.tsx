import type { CodeTourRecord } from '@funny/shared/contracts/code-tour';
import {
  codeTourNoteCount,
  codeTourReferencedFiles,
  codeTourRiskCount,
} from '@funny/shared/contracts/code-tour';
import {
  AlertTriangle,
  CheckCircle2,
  Columns2,
  GitBranch,
  Info,
  LayoutGrid,
  ListChecks,
  RefreshCw,
  Trash2,
} from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

export type LayoutMode = 'split' | 'canvas' | 'steps';

const MODE_OPTIONS: ReadonlyArray<{
  id: LayoutMode;
  label: string;
  icon: typeof Columns2;
  needsCanvas: boolean;
}> = [
  { id: 'split', label: 'Split', icon: Columns2, needsCanvas: true },
  { id: 'canvas', label: 'Canvas', icon: LayoutGrid, needsCanvas: true },
  { id: 'steps', label: 'Steps', icon: ListChecks, needsCanvas: false },
];

function LayoutModeSwitcher({
  mode,
  hasCanvas,
  onChange,
}: {
  mode: LayoutMode;
  hasCanvas: boolean;
  onChange: (mode: LayoutMode) => void;
}) {
  return (
    <div className="bg-muted text-2xs inline-flex rounded-md p-0.5">
      {MODE_OPTIONS.flatMap((opt) => {
        if (opt.needsCanvas && !hasCanvas) return [];
        const Icon = opt.icon;
        return [
          <button
            key={opt.id}
            type="button"
            onClick={() => onChange(opt.id)}
            className={cn(
              'inline-flex items-center gap-1 rounded px-2 py-1 transition-colors',
              mode === opt.id
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Icon className="h-3 w-3" />
            {opt.label}
          </button>,
        ];
      })}
    </div>
  );
}

function FilterToggle({
  filter,
  onChange,
}: {
  filter: 'all' | 'remaining';
  onChange: (f: 'all' | 'remaining') => void;
}) {
  return (
    <div className="bg-muted text-2xs inline-flex rounded-md p-0.5">
      {(['all', 'remaining'] as const).map((value) => (
        <button
          key={value}
          type="button"
          onClick={() => onChange(value)}
          className={cn(
            'rounded px-1.5 py-0.5 capitalize transition-colors',
            filter === value
              ? 'bg-background text-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {value}
        </button>
      ))}
    </div>
  );
}

function StatsSummary({ record }: { record: CodeTourRecord }) {
  const { document: doc, progress } = record;
  const totalFiles = codeTourReferencedFiles(doc).length;
  const risks = codeTourRiskCount(doc);
  const notes = codeTourNoteCount(doc);

  return (
    <div className="text-muted-foreground text-2xs flex flex-wrap items-center gap-3 tabular-nums">
      <span className="inline-flex items-center gap-1">
        <CheckCircle2 className="text-primary h-3 w-3" />
        <strong className="text-foreground">
          {progress.checkedStepIds.length}/{doc.steps.length}
        </strong>{' '}
        steps
      </span>
      {totalFiles > 0 && (
        <span>
          <strong className="text-foreground">
            {progress.checkedFiles.length}/{totalFiles}
          </strong>{' '}
          files
        </span>
      )}
      {risks > 0 && (
        <span className="text-status-warning inline-flex items-center gap-1">
          <AlertTriangle className="h-3 w-3" />
          {risks} {risks === 1 ? 'risk' : 'risks'}
        </span>
      )}
      {notes > 0 && (
        <span className="inline-flex items-center gap-1">
          <Info className="h-3 w-3" />
          {notes} {notes === 1 ? 'note' : 'notes'}
        </span>
      )}
    </div>
  );
}

function TitleMeta({ record }: { record: CodeTourRecord }) {
  const { document: doc } = record;
  const branchLabel =
    doc.headBranch || doc.baseBranch
      ? `${doc.headBranch ?? 'HEAD'}${doc.baseBranch ? ` → ${doc.baseBranch}` : ''}`
      : null;

  return (
    <div className="min-w-0 space-y-0.5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-foreground truncate text-sm font-semibold">{doc.title}</h2>
        <Badge variant="outline" size="xs">
          v{record.version}
        </Badge>
        {doc.prNumber && (
          <Badge variant="secondary" size="xs">
            PR #{doc.prNumber}
          </Badge>
        )}
        {branchLabel && (
          <span className="text-muted-foreground text-2xs inline-flex items-center gap-1 font-mono">
            <GitBranch className="h-3 w-3" />
            {branchLabel}
          </span>
        )}
      </div>
      <StatsSummary record={record} />
    </div>
  );
}

export function CodeTourDetailHeader({
  record,
  mode,
  filter,
  requesting,
  onModeChange,
  onFilterChange,
  onRegenerate,
  onDelete,
}: {
  record: CodeTourRecord;
  mode: LayoutMode;
  filter: 'all' | 'remaining';
  requesting: boolean;
  onModeChange: (m: LayoutMode) => void;
  onFilterChange: (f: 'all' | 'remaining') => void;
  onRegenerate: () => void;
  onDelete: () => void;
}) {
  const totalSteps = record.document.steps.length;
  const pct =
    totalSteps > 0 ? Math.round((record.progress.checkedStepIds.length / totalSteps) * 100) : 0;

  return (
    <div className="border-border shrink-0 space-y-2 border-b px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <TitleMeta record={record} />
        <div className="flex items-center gap-2">
          <LayoutModeSwitcher
            mode={mode}
            hasCanvas={Boolean(record.document.overviewFlow)}
            onChange={onModeChange}
          />
          {mode !== 'canvas' && <FilterToggle filter={filter} onChange={onFilterChange} />}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onRegenerate}
            disabled={requesting}
            aria-label="Regenerate code tour"
          >
            <Spinner icon={RefreshCw} size="xs" spinning={requesting} />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onDelete}
            aria-label="Delete code tour"
          >
            <Trash2 className="icon-xs" />
          </Button>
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

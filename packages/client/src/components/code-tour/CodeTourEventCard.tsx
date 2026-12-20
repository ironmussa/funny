import type { CodeTourUpdatedEventData } from '@funny/shared/contracts/code-tour';
import { AlertTriangle, BookOpenCheck, FileCode2, ListChecks } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useViewSwitch } from '@/hooks/use-view-switch';
import { useUIStore } from '@/stores/ui-store';

interface CodeTourEventCardProps {
  data: CodeTourUpdatedEventData;
  threadId?: string;
}

export function CodeTourEventCard({ data, threadId }: CodeTourEventCardProps) {
  const { open } = useViewSwitch();

  return (
    <div
      className="border-border bg-card my-2 flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 shadow-xs"
      data-testid="code-tour-event-card"
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <div className="bg-primary/10 text-primary mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md">
          <BookOpenCheck className="h-4 w-4" />
        </div>
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-foreground truncate text-xs font-semibold">{data.title}</span>
            <Badge variant="outline" size="xs">
              v{data.version}
            </Badge>
          </div>
          <div className="text-muted-foreground text-2xs flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <ListChecks className="h-3 w-3" />
              {data.stepCount} {data.stepCount === 1 ? 'step' : 'steps'}
            </span>
            <span className="inline-flex items-center gap-1">
              <FileCode2 className="h-3 w-3" />
              {data.fileCount} {data.fileCount === 1 ? 'file' : 'files'}
            </span>
            {data.riskCount > 0 && (
              <span className="text-status-warning inline-flex items-center gap-1">
                <AlertTriangle className="h-3 w-3" />
                {data.riskCount} {data.riskCount === 1 ? 'risk' : 'risks'}
              </span>
            )}
          </div>
        </div>
      </div>

      <Button
        type="button"
        size="xs"
        variant="secondary"
        onClick={() => {
          if (threadId) useUIStore.getState().setSelectedCodeTourThreadId(threadId);
          open('code-tours');
        }}
        data-testid="code-tour-event-open"
      >
        Open Code Tour
      </Button>
    </div>
  );
}

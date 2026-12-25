import type { CodeTourUpdatedEventData } from '@funny/shared/contracts/code-tour';
import { AlertTriangle, BookOpenCheck, FileCode2, ListChecks } from 'lucide-react';

import { EventCard } from '@/components/thread/EventCard';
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
    <EventCard
      className="flex flex-wrap items-center justify-between gap-3"
      data-testid="code-tour-event-card"
    >
      <div className="flex min-w-0 items-start gap-2">
        <BookOpenCheck className="icon-sm text-muted-foreground mt-0.5 shrink-0" />
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-foreground truncate font-medium">{data.title}</span>
            <Badge variant="outline" size="xs">
              v{data.version}
            </Badge>
          </div>
          <div className="text-muted-foreground flex flex-wrap items-center gap-3">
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
    </EventCard>
  );
}
